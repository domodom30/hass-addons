import EventEmitter from 'node:events';
import https from 'node:https';
import store from './store.js';
import { readOperationLogIncremental, selectNewOperations } from './oplog.js';
import { latestOperation } from './mqttTopics.js';
import { shouldForceMonitorRecovery, MONITOR_SILENCE_MS } from './monitorHealth.js';
import { getRecordTypeName } from './logOperateNames.js';
import { resolveCategory } from './recordTypes.js';
import { TTLockClient, AudioManage, LockedStatus, LogOperateCategory, LogOperateNames } from '@domodom30/ttlock-sdk-js';

const ScanType = Object.freeze({
  NONE: 0,
  AUTOMATIC: 1,
  MANUAL: 2
});

const SCAN_MAX = 3;

/**
 * Sleep for
 * @param ms miliseconds
 */
async function sleep(ms) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/**
 * Option numérique d'environnement, avec défaut et plancher : `parseInt(...) || défaut`
 * remplaçait 0 par le défaut mais laissait passer une valeur négative (cooldowns désactivés
 * → tempête de reconnexions, timeout offline négatif → toutes les serrures offline).
 * @param {string} name
 * @param {number} fallback
 * @param {number} min
 */
function envInt(name, fallback, min) {
  const value = parseInt(process.env[name], 10);
  return Number.isFinite(value) ? Math.max(value, min) : fallback;
}

/**
 * Wrap a promise with a timeout
 * @param {Promise} promise
 * @param {number} ms timeout in milliseconds
 * @param {string} label label for error message
 */
function withTimeout(promise, ms, label) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('BLE timeout (' + label + ')')), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/**
 * Budgets des opérations d'identifiants et du reset, tenues sous le mutex radio global.
 * Filets de sécurité, volontairement larges : le SDK borne chaque commande (~10 s), mais
 * pas la séquence complète (login admin + commande(s) + pagination des listes). Couper une
 * écriture en cours rend son issue incertaine — le budget ne doit tomber que sur une
 * session réellement bloquée.
 */
const CREDENTIAL_OP_TIMEOUT_MS = 90 * 1000;
/** Enrôlement d'empreinte : plusieurs posés du doigt, jusqu'à ~10 s chacun côté SDK. */
const FINGERPRINT_ENROL_TIMEOUT_MS = 150 * 1000;

/**
 * Borne une opération BLE de session et, à l'échéance, coupe la session plutôt que de la
 * laisser vivre : sans déconnexion, la promesse du SDK continuerait après notre abandon et
 * entrerait en collision avec la session suivante (« Command already in progress »). Les
 * boucles du SDK sortent sur `!connected` ; la pause laisse ce retour se produire avant
 * qu'on rende la radio.
 * @param {import('ttlock-sdk-js').TTLock} lock
 * @param {Promise} promise
 * @param {number} ms
 * @param {string} label
 */
async function withSessionTimeout(lock, promise, ms, label) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(async () => {
      console.warn(`BLE timeout (${label}) après ${ms / 1000}s — déconnexion forcée`);
      if (lock.isConnected()) await lock.disconnect().catch(() => {});
      await sleep(1000);
      reject(new Error('BLE timeout (' + label + ')'));
    }, ms);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer);
  }
}
/**
 * Events:
 * - lockListChanged - when a lock was found during scanning
 * - lockPaired - a lock was paired
 * - lockConnected - a connetion to a lock was estabilisehed
 * - lockLock - a lock was locked
 * - lockUnlock - a lock was unlocked
 * - scanStart - scanning has started
 * - scanStop - scanning has stopped
 */
class Manager extends EventEmitter {
  constructor() {
    super();
    this.startupStatus = -1;
    this.client = undefined;
    this.scanning = false;
    /** @type {NodeJS.Timeout} */
    this.scanTimer = undefined;
    this.scanCounter = 0;
    /** @type {Map<string, import('ttlock-sdk-js').TTLock>} Locks that are paired and were seen during the BLE scan */
    this.pairedLocks = new Map();
    /** @type {Map<string, import('ttlock-sdk-js').TTLock>} Locks that are pairable and were seen during the BLE scan */
    this.newLocks = new Map();
    /** @type {Map<string, import('ttlock-sdk-js').TTLock>} Locks found during scan that we need to connect to at least once to get their information */
    this.connectQueue = new Map();
    /** @type {Set<string>} Addresses of locks where a user operation is in progress */
    this.waitingForConnect = new Set();
    /** @type {Map<string, NodeJS.Timeout>} Pending/running retry timers keyed by address */
    this.connectRetryTimers = new Map();
    /** @type {Map<string, Promise<void>>} Per-lock BLE mutex tail (serializes BLE access on a given address) */
    this._bleMutex = new Map();
    /**
     * @type {Promise<void>} Global BLE-radio serialization chain. A single BLE adapter can
     * only hold one GATT connection at a time — per-address locking let connects to different
     * locks run concurrently and collide (both `connect()` return false / time out). Every
     * _acquireMutex caller now waits on this chain so exactly one lock holds the radio at once.
     */
    this._radioChain = Promise.resolve();
    /** @type {Map<string, () => void>} Active mutex release functions keyed by address — held between _connectLock and _releaseConnect */
    this._mutexReleases = new Map();
    /** @type {Map<string, boolean>} Last known audio (lockSound) status per lock — populated by successful BLE reads/writes */
    this._cachedAudio = new Map();
    /** @type {Map<string, number>} Last known autoLockTime per lock */
    this._cachedAutoLock = new Map();
    /** @type {Map<string, Promise<{passcodes: any, cards: any, fingers: any}>>} In-flight getCredentials promises — coalesces duplicate concurrent requests */
    this._pendingCredentials = new Map();
    /** @type {Map<string, Promise<any>>} In-flight lockLock promises — coalesces duplicate concurrent requests */
    this._pendingLock = new Map();
    /** @type {Map<string, Promise<any>>} In-flight unlockLock promises — coalesces duplicate concurrent requests */
    this._pendingUnlock = new Map();
    /**
     * @type {Map<string, 'LOCK'|'UNLOCK'>} Dernière intention demandée par serrure. Une
     * commande (ou sa relance) qui ne correspond plus à cette intention est abandonnée : sans
     * cela, UNLOCK → LOCK → UNLOCK pouvait finir verrouillé (le second UNLOCK fusionné avec le
     * premier, le LOCK exécuté en dernier), ou une relance d'UNLOCK passer après un LOCK.
     */
    this._desiredState = new Map();
    /**
     * @type {number} Opérations utilisateur en attente de la radio. Les tâches de fond
     * (lecture du journal, vérification d'état, connexion initiale) s'effacent quand il est
     * non nul, au lieu de faire attendre un lock/unlock jusqu'à une minute derrière elles.
     */
    this._userOpsWaiting = 0;
    /** @type {Map<string, NodeJS.Timeout>} timers de vérification après auto-verrouillage */
    this._autoLockCheckTimers = new Map();
    /** @type {number} epoch ms du dernier redémarrage automatique de l'ESP32 */
    this._lastAutoEsp32RebootAt = 0;
    /** @type {'none'|'noble'} */
    this.gateway = 'none';
    this.gateway_host = '';
    this.gateway_port = 0;
    this.gateway_key = '';
    this.gateway_user = '';
    this.gateway_pass = '';
    /**
     * Health of the link to the noble websocket gateway, surfaced to the UI.
     * 'n/a' when no gateway is configured (local BLE adapter), 'unknown' when
     * the SDK internals could not be reached to observe it.
     * @type {'n/a'|'connecting'|'connected'|'disconnected'|'unknown'}
     */
    this.gatewayStatus = 'n/a';
    /** @type {boolean} true once the gateway socket has opened at least once */
    this._gatewayEverConnected = false;
    /** @type {NodeJS.Timeout|undefined} debounce timer for monitor recovery */
    this._gatewayRecoveryTimer = undefined;
    /** @type {boolean} guard so the RWS listeners are attached only once */
    this._gatewayWatchdogAttached = false;
    /** @type {NodeJS.Timeout|undefined} periodic monitor-health watchdog */
    this._gatewayWatchdogInterval = undefined;
    /** @type {boolean} re-entrancy guard for _ensureMonitoring */
    this._ensuringMonitor = false;
    /** @type {boolean} true between a successful rebootEsp32() call and the next 'connected' event */
    this._esp32RebootPending = false;
    /**
     * @type {Map<string, number>} address → epoch ms of the last BLE contact (raw
     * advertisement or successful connect). Feeds the reachability watchdog below —
     * the only signal that drives the per-lock MQTT availability topic back to
     * 'offline' (see ha.js _onLockOffline / mqttTopics lockAvailabilityTopic).
     */
    this._lastSeen = new Map();
    /** @type {Set<string>} addresses currently published as MQTT-offline (avoids duplicate emits) */
    this._offlineLocks = new Set();
    /** @type {NodeJS.Timeout|undefined} periodic lock-reachability watchdog */
    this._lockOfflineWatchdog = undefined;
    /**
     * @type {Map<string, number>} address → epoch ms du dernier événement `disconnected`
     * traité. Une déconnexion en mode gateway remonte la chaîne
     * NobleWebsocketBinding → NobleDevice → TTBluetoothDevice → TTLock, dont aucun maillon
     * n'a de garde d'idempotence : le même événement arrive jusqu'à deux fois.
     */
    this._lastDisconnectAt = new Map();
    /** @type {number} epoch ms de la dernière reprise forcée du monitor (cf. _monitorLooksStale) */
    this._lastMonitorRecoveryAt = 0;
  }

  async init() {
    if (this.client === undefined) {
      try {
        let clientOptions = { largeMtu: true };

        if (this.gateway == 'noble') {
          clientOptions.scannerType = 'noble-websocket';
          clientOptions.scannerOptions = {
            websocketHost: this.gateway_host,
            websocketPort: this.gateway_port,
            websocketAesKey: this.gateway_key,
            websocketUsername: this.gateway_user,
            websocketPassword: this.gateway_pass
          };
        }

        this.client = new TTLockClient(clientOptions);
        this.updateClientLockDataFromStore();

        this.client.on('ready', () => {
          if (this.startupStatus !== 0) {
            console.log('BLE adapter ready (delayed)');
            this.startupStatus = 0;
            this.emit('adapterReady');
          }
          this.client.startMonitor();
        });
        this.client.on('foundLock', this._onFoundLock.bind(this));
        this.client.on('scanStart', this._onScanStarted.bind(this));
        this.client.on('scanStop', this._onScanStopped.bind(this));
        this.client.on('monitorStart', () => {
          if (this._monitorActiveLogged) return;
          this._monitorActiveLogged = true;
          console.log('Monitor started');
        });
        this.client.on('monitorStop', () => {
          if (!this._monitorActiveLogged) return;
          this._monitorActiveLogged = false;
          console.log('Monitor stopped');
        });
        this.client.on('updatedLockData', this._onUpdatedLockData.bind(this));
        const adapterReady = await this.client.prepareBTService();
        if (!adapterReady) {
          console.warn('BLE adapter not ready within timeout — waiting for delayed ready event');
        }
        this.startupStatus = adapterReady ? 0 : 1;
        if (this.gateway === 'noble') {
          this._attachGatewayWatchdog();
        }
        this._startMonitorWatchdog();
        this._startLockOfflineWatchdog();
      } catch (error) {
        console.log(error);
        this.startupStatus = 1;
      }
    }
  }

  updateClientLockDataFromStore() {
    const lockData = store.getLockData();
    this.client.setLockData(Array.isArray(lockData) ? lockData : []);
  }

  setNobleGateway(gateway_host, gateway_port, gateway_key, gateway_user, gateway_pass) {
    this.gateway = 'noble';
    this.gateway_host = gateway_host;
    this.gateway_port = gateway_port;
    this.gateway_key = gateway_key;
    this.gateway_user = gateway_user;
    this.gateway_pass = gateway_pass;
    this.gatewayStatus = 'connecting';
  }

  getStartupStatus() {
    return this.startupStatus;
  }

  /**
   * Health of the noble websocket gateway link, for the status payload.
   * @returns {'n/a'|'connecting'|'connected'|'disconnected'|'unknown'}
   */
  getGatewayStatus() {
    return this.gatewayStatus;
  }

  /**
   * `host:port` of the configured noble gateway (for the UI tooltip), or '' in
   * local BLE mode.
   * @returns {string}
   */
  getGatewayHost() {
    return this.gateway === 'noble' ? `${this.gateway_host}:${this.gateway_port}` : '';
  }

  /**
   * Force a reconnect of the noble WebSocket gateway.
   * Closes the current socket (reconnecting-websocket will reopen it automatically),
   * then waits up to 15 s for the link to come back up.
   * @returns {Promise<boolean>} true if the gateway is connected again within the timeout
   */
  async restartGateway() {
    if (this.gateway !== 'noble') return false;
    const ws = this.client?.bleService?.scanner?.noble?._bindings?.ws;
    if (!ws || typeof ws.reconnect !== 'function') {
      console.warn('[Gateway] restartGateway: socket interne introuvable');
      return false;
    }
    console.log('[Gateway] Reconnexion forcée…');
    this._setGatewayStatus('connecting');
    ws.reconnect();
    const ready = await this._waitForGatewayReady(15000);
    console.log(ready ? '[Gateway] Reconnexion réussie' : '[Gateway] Timeout lors de la reconnexion');
    return ready;
  }

  /**
   * Trigger a hardware reboot of the ESP32 gateway via its HTTPS /restart endpoint
   * (POST + X-Gateway-Action header; gateway firmware older than this change
   * only accepts GET and will answer 404).
   * The ESP32 cert is self-signed so certificate validation is disabled.
   * @returns {Promise<boolean>} true if the ESP32 acknowledged the reboot request
   */
  async rebootEsp32() {
    if (this.gateway !== 'noble') return false;
    if (this._esp32RebootPending) return true;
    return new Promise((resolve) => {
      const auth = Buffer.from(`${this.gateway_user}:${this.gateway_pass}`).toString('base64');
      const options = {
        hostname: this.gateway_host,
        port: 443,
        path: '/restart',
        // Gateway firmware requires POST + X-Gateway-Action (CSRF guard)
        method: 'POST',
        rejectUnauthorized: false,
        headers: {
          'Authorization': `Basic ${auth}`,
          'X-Gateway-Action': '1',
          'Content-Length': 0
        },
        timeout: 10000
      };
      let settled = false;
      const settle = (success) => {
        if (settled) return;
        settled = true;
        if (success) {
          this._esp32RebootPending = true;
          setTimeout(() => {
            const ws = this.client?.bleService?.scanner?.noble?._bindings?.ws;
            if (ws && typeof ws.reconnect === 'function') {
              console.log('[Gateway] rebootEsp32: reconnexion noble WS forcée');
              ws.reconnect();
            }
          }, 2000);
        }
        resolve(success);
      };
      const req = https.request(options, (res) => {
        res.resume();
        console.log(`[Gateway] ESP32 reboot HTTP ${res.statusCode}`);
        settle(res.statusCode === 200);
      });
      req.on('timeout', () => { req.destroy(); settle(false); });
      req.on('error', (err) => {
        if (err.code === 'ECONNRESET') {
          console.log('[Gateway] rebootEsp32: connexion fermée par l\'ESP32 (reboot en cours)');
          settle(true);
        } else {
          console.warn('[Gateway] rebootEsp32 HTTP error:', err.message);
          settle(false);
        }
      });
      req.end();
    });
  }

  /**
   * @param {'n/a'|'connecting'|'connected'|'disconnected'|'unknown'} status
   */
  _setGatewayStatus(status) {
    if (this.gatewayStatus === status) return;
    this.gatewayStatus = status;
    if (status === 'connected' && this._esp32RebootPending) {
      this._esp32RebootPending = false;
      console.log('[Gateway] ESP32 redémarré — passerelle de retour en ligne');
    } else {
      console.log(`[Gateway] État du lien: ${status}`);
    }
    this.emit('gatewayStatusChanged', status);
  }

  /**
   * Observe the gateway websocket connection so the UI can show its health and
   * so monitoring is re-armed after a reconnect.
   *
   * The SDK only emits `stateChange` once (on the very first connect), so a
   * later gateway drop is otherwise invisible: `startupStatus` stays 0, the
   * scan silently dies and the user gets no feedback. We reach the underlying
   * `reconnecting-websocket` through the SDK object graph and attach our own
   * open/close listeners. This is read-only/additive (it never alters SDK
   * behaviour) and fully feature-detected — if the SDK shape changes the
   * status degrades to 'unknown' instead of crashing.
   */
  _attachGatewayWatchdog() {
    if (this._gatewayWatchdogAttached) return;
    const ws = this.client?.bleService?.scanner?.noble?._bindings?.ws;
    if (!ws || typeof ws.addEventListener !== 'function') {
      console.warn('[Gateway] Impossible d\'observer le socket du SDK (structure interne inattendue) — état du lien indisponible.');
      this._setGatewayStatus('unknown');
      return;
    }
    this._gatewayWatchdogAttached = true;

    if (ws._options && typeof ws._options === 'object') {
      ws._options.minReconnectionDelay = 300;
      ws._options.connectionTimeout = 2000;
    }

    this._setGatewayStatus(ws.readyState === 1 ? 'connected' : 'connecting');
    if (ws.readyState === 1) this._gatewayEverConnected = true;

    ws.addEventListener('open', () => {
      const reconnect = this._gatewayEverConnected;
      this._gatewayEverConnected = true;
      this._setGatewayStatus('connected');
      if (reconnect) this._scheduleGatewayRecovery();
    });
    const onDown = () => {
      if (this.gatewayStatus !== 'disconnected') this._setGatewayStatus('disconnected');
    };
    ws.addEventListener('close', onDown);
    ws.addEventListener('error', onDown);
  }

  /**
   * Safety net: lock-op-driven monitor cycling (and the silent-false
   * startMonitor() at _onScanStopped/_onLockDisconnected) can leave the
   * monitor off even while the radio is available. A periodic check re-arms it
   * when the BLE path is idle, independently of the gateway reconnect fast path.
   * Actif dans tous les modes : en BLE local, rien ne relançait un monitor arrêté.
   */
  _startMonitorWatchdog() {
    if (!this._gatewayWatchdogInterval) {
      this._gatewayWatchdogInterval = setInterval(() => {
        this._ensureMonitoring(this._monitorLooksStale());
      }, 20000);
      if (typeof this._gatewayWatchdogInterval.unref === 'function') {
        this._gatewayWatchdogInterval.unref();
      }
    }
  }

  /**
   * Debounced fast path: re-arm the BLE monitor right after a gateway
   * reconnect (the periodic watchdog would otherwise pick it up within 20 s).
   */
  _scheduleGatewayRecovery() {
    if (this._gatewayRecoveryTimer) clearTimeout(this._gatewayRecoveryTimer);
    this._gatewayRecoveryTimer = setTimeout(() => {
      this._gatewayRecoveryTimer = undefined;
      this._ensureMonitoring();
    }, 500);
  }

  /**
   * Block up to `ms` waiting for the noble gateway link to be connected.
   * Returns immediately true in local BLE mode (no gateway).
   * @param {number} ms
   * @returns {Promise<boolean>}
   */
  async _waitForGatewayReady(ms) {
    if (this.gateway !== 'noble') return true;
    const deadline = Date.now() + ms;
    while (this.gatewayStatus !== 'connected' && Date.now() < deadline) {
      await sleep(200);
    }
    return this.gatewayStatus === 'connected';
  }

  /**
   * Le monitor se déclare-t-il actif alors qu'aucune publicité BLE n'arrive plus ?
   *
   * `isMonitoring()` ne dit pas si la radio écoute, seulement ce que le scanner croit de
   * lui-même — et cette croyance survit à un transport mort. Les publicités reçues, elles,
   * ne mentent pas : une serrure TTLock émet toutes les quelques secondes. Un silence
   * prolongé alors qu'on se croit en écoute justifie de forcer un cycle stop/start, seul
   * moyen de sortir d'un état où toutes les gardes d'idempotence sont trompées.
   *
   * Se déclenche bien avant le watchdog de disponibilité (15 min) pour que la réparation
   * précède le passage des serrures en `offline`.
   * @returns {boolean}
   */
  _monitorLooksStale() {
    const stale = shouldForceMonitorRecovery({
      monitoring: this.client?.isMonitoring?.() === true,
      lastSeen: this._lastSeen.values(),
      now: Date.now(),
      lastRecoveryAt: this._lastMonitorRecoveryAt
    });
    if (stale) {
      this._lastMonitorRecoveryAt = Date.now();
      console.warn(
        `[Gateway] Monitor déclaré actif mais aucune publicité BLE depuis plus de ` +
        `${Math.round(MONITOR_SILENCE_MS / 1000)}s — reprise forcée du scan.`
      );
      this._verifyMonitorRecovery();
    }
    return stale;
  }

  /** Fenêtre laissée à une reprise forcée pour produire une publicité BLE. */
  static get RECOVERY_VERIFY_MS() { return 30 * 1000; }

  /**
   * Vérifier qu'une reprise forcée a réellement ramené du trafic BLE, et escalader sinon.
   *
   * `_ensureMonitoring` conclut au succès dès que `isMonitoring()` repasse à true — or c'est
   * précisément le drapeau dont `monitorHealth` explique qu'il ment quand le transport est
   * mort. La reprise se déclarait donc réussie (`Reconnecté — monitor BLE actif: true`) sans
   * qu'aucune publicité ne revienne, et plus rien ne retentait avant l'expiration du cooldown.
   *
   * Seule preuve admissible, ici comme dans monitorHealth : la réception effective d'une
   * publicité. À défaut, on remonte d'un cran — réouverture du websocket de la passerelle,
   * qui reconstruit la pile côté SDK, là où un cycle stop/start de plus ne ferait que
   * retomber sur le même état interne périmé.
   */
  _verifyMonitorRecovery() {
    if (this._recoveryVerifyTimer) clearTimeout(this._recoveryVerifyTimer);
    const before = this._mostRecentLastSeen();
    const startedAt = Date.now();
    this._recoveryVerifyTimer = setTimeout(() => {
      this._recoveryVerifyTimer = undefined;
      const after = this._mostRecentLastSeen();
      if (after > before) {
        console.log(
          `[Gateway] Reprise forcée confirmée — publicité BLE reçue après ` +
          `${Math.round((after - startedAt) / 1000)}s.`
        );
        return;
      }
      console.warn(
        `[Gateway] Toujours aucune publicité BLE ${Math.round(Manager.RECOVERY_VERIFY_MS / 1000)}s ` +
        `après la reprise forcée — escalade: réouverture du lien passerelle.`
      );
      this._escalateMonitorRecovery();
    }, Manager.RECOVERY_VERIFY_MS);
    if (typeof this._recoveryVerifyTimer.unref === 'function') {
      this._recoveryVerifyTimer.unref();
    }
  }

  /** Horodatage du contact BLE le plus récent, toutes serrures confondues (0 si aucun). */
  _mostRecentLastSeen() {
    let mostRecent = 0;
    for (const timestamp of this._lastSeen.values()) {
      if (typeof timestamp === 'number' && timestamp > mostRecent) mostRecent = timestamp;
    }
    return mostRecent;
  }

  /**
   * Forcer la reconstruction du lien passerelle après une reprise inefficace.
   *
   * `reconnect()` de reconnecting-websocket ferme le socket courant et en rouvre un ; le
   * handler 'open' déjà en place (cf. _attachGatewayWatchdog) rejoue alors
   * _scheduleGatewayRecovery, donc le monitor est ré-armé sur une pile neuve. Sans effet en
   * BLE local (pas de passerelle) : le cycle stop/start forcé du watchdog reste le seul levier.
   */
  _escalateMonitorRecovery() {
    if (this.gateway !== 'noble') {
      this._ensureMonitoring(true);
      return;
    }
    const ws = this.client?.bleService?.scanner?.noble?._bindings?.ws;
    if (!ws || typeof ws.reconnect !== 'function') {
      console.warn('[Gateway] Escalade impossible (socket SDK inaccessible) — nouvelle reprise au prochain cycle.');
      this._ensureMonitoring(true);
      return;
    }
    try {
      ws.reconnect();
    } catch (error) {
      console.warn('[Gateway] Échec de la réouverture du lien passerelle:', error.message);
      this._ensureMonitoring(true);
    }
  }

  /**
   * Débloque l'état interne du scanner noble avant une reprise forcée.
   *
   * `NobleScanner.startScan()` n'accepte de démarrer que depuis `scannerState`
   * "unknown"/"stopped". Si un transport meurt sans émettre `poweredOff`, cet état reste
   * figé sur "scanning" et tout `startMonitor()` ultérieur échoue silencieusement — y
   * compris après que le manager a remis `client.monitoring`/`scanning` à zéro. Le
   * remettre à "stopped" est le seul moyen de sortir de là sans redémarrer l'addon.
   *
   * Couplage interne assumé, dans la même veine que l'escape hatch sur
   * `client.monitoring` : entièrement feature-detected, dégrade en no-op si la forme du
   * SDK change. À réserver au chemin forcé — en fonctionnement normal c'est le SDK qui
   * doit gérer son état.
   */
  _resetScannerState() {
    const scanner = this.client?.bleService?.scanner;
    if (!scanner || typeof scanner.scannerState !== 'string') return;
    if (scanner.scannerState === 'scanning' || scanner.scannerState === 'starting') {
      scanner.scannerState = 'stopped';
    }
  }

  /**
   * Ensure the BLE monitor is actually running when the gateway is up and the
   * BLE path is idle.
   *
   * Why this is non-trivial: `TTLockClient.stopMonitor()` is a no-op when
   * `isMonitoring()` is already false (a lock op just stopped the scan) and it
   * never resets the internal `monitoring` flag, so a later `startMonitor()`
   * early-returns false forever — the monitor stays dead until a manual scan.
   * We detect that wedged state and clear the internal flags before retrying.
   * Reaching `client.monitoring/scanning` is internal coupling, but it is
   * feature-detected (typeof guard) and degrades to a no-op if the SDK shape
   * changes — never a crash.
   *
   * @param {boolean} [force] ignore le court-circuit `isMonitoring()`. À n'utiliser que
   * lorsqu'un signal indépendant du SDK contredit cet état (cf. _monitorLooksStale) :
   * sans cela, un scanner qui se déclare actif à tort ne serait jamais réparé, puisque
   * c'est précisément cette valeur qui ment. Les gardes « radio occupée » restent
   * actives dans tous les cas — on ne coupe jamais une opération BLE en cours.
   */
  async _ensureMonitoring(force = false) {
    if (this.gateway === 'noble' && this.gatewayStatus !== 'connected') return;
    if (this._ensuringMonitor) return;
    if (this.scanning || this.waitingForConnect.size > 0 || this._bleMutex.size > 0) return;
    if (!force && this.client?.isMonitoring?.()) return;

    this._ensuringMonitor = true;
    try {
      for (let attempt = 1; attempt <= 3; attempt++) {
        if (!force && this.client.isMonitoring()) return;
        try {
          await this.client.stopMonitor();
        } catch (error) {
          console.debug('[Gateway] stopMonitor (best-effort) a échoué:', error.message);
        }
        let wait = 20;
        while (this.client.monitoring === true && !this.client.isMonitoring() && wait-- > 0) {
          await sleep(100);
        }
        if (typeof this.client.monitoring === 'boolean' && !this.client.isMonitoring()) {
          this.client.monitoring = false;
          if (typeof this.client.scanning === 'boolean') this.client.scanning = false;
        }
        if (force) this._resetScannerState();
        await this.client.startMonitor();
        let poll = 30;
        while (!this.client.isMonitoring() && poll-- > 0) {
          await sleep(100);
        }
        if (this.client.isMonitoring()) {
          console.log('[Gateway] Reconnecté — monitor BLE actif: true');
          return;
        }
        await sleep(attempt * 1000);
      }
      console.warn('[Gateway] Monitor BLE toujours inactif après reprise — nouvelle tentative au prochain cycle du watchdog.');
    } catch (error) {
      console.warn('[Gateway] Échec de la reprise du monitor:', error.message);
    } finally {
      this._ensuringMonitor = false;
    }
  }

  async startScan() {
    if (!this.scanning) {
      await this.client.stopMonitor();
      const res = await this.client.startScanLock();
      if (res) {
        this._scanTimer();
      }
      return res;
    }
    return false;
  }

  async stopScan() {
    if (this.scanning) {
      if (this.scanTimer !== undefined) {
        clearTimeout(this.scanTimer);
        this.scanTimer = undefined;
      }
      return await this.client.stopScanLock();
    }
    return false;
  }

  getIsScanning() {
    return this.scanning;
  }

  getPairedVisible() {
    return this.pairedLocks;
  }

  getNewVisible() {
    return this.newLocks;
  }

  getLastPasscodeError(address) {
    const lock = this.pairedLocks.get(address);
    return lock?.lastPasscodeError ?? null;
  }

  /**
   * Init a new lock
   * @param {string} address MAC address
   */
  async initLock(address) {
    const lock = this.newLocks.get(address);
    if (lock === undefined) return false;
    if (!(await this._connectLock(lock, false))) return false;
    try {
      const res = await withTimeout(lock.initLock(), 40000, 'initLock ' + address);
      if (res !== false) {
        this.pairedLocks.set(lock.getAddress(), lock);
        this.newLocks.delete(lock.getAddress());
        this._bindLockEvents(lock);
        this._saveLockFeatures(lock);
        if (lock.deviceInfo) {
          store.setDeviceInfo(lock.getAddress(), lock.deviceInfo);
        }
        this.emit('lockPaired', lock);
        return true;
      }
      return false;
    } catch (error) {
      console.error(error);
      return false;
    } finally {
      this._releaseConnect(address);
    }
  }

  async unlockLock(address) {
    return this._requestLockState(address, 'UNLOCK');
  }

  async lockLock(address) {
    return this._requestLockState(address, 'LOCK');
  }

  /**
   * Point d'entrée commun de lockLock/unlockLock.
   *
   * La dernière intention gagne (`_desiredState`) : une demande identique à une commande
   * déjà en vol la rejoint, une demande opposée la rend obsolète — l'ancienne cesse ses
   * relances et, si elle n'a pas encore obtenu la radio, ne s'exécute pas du tout.
   * @param {string} address
   * @param {'LOCK'|'UNLOCK'} target
   */
  async _requestLockState(address, target) {
    this._desiredState.set(address, target);
    const pending = target === 'LOCK' ? this._pendingLock : this._pendingUnlock;
    if (pending.has(address)) {
      console.log(`${target} already in progress for`, address, '— reusing pending request');
      return pending.get(address);
    }
    const promise = this._doLockCommand(address, target);
    pending.set(address, promise);
    try {
      return await promise;
    } finally {
      pending.delete(address);
    }
  }

  /**
   * Exécute LOCK/UNLOCK avec une échéance globale et SANS relâcher la radio entre les
   * tentatives (avant, une relance repassait en fin de file — derrière une commande opposée
   * arrivée entre-temps, qu'elle venait alors défaire).
   *
   * Pas de login admin préalable : lock()/unlock() du SDK négocient leur propre challenge
   * (getPsFromLock). Le checkAdmin+checkRandom imposé avant coûtait deux allers-retours BLE
   * (jusqu'à ~25 s en cas de non-réponse) et ses échecs déclenchaient des reconnexions
   * inutiles. La dernière tentative repasse par le chemin complet (connect(false) + login
   * admin) en filet de sécurité pour les firmwares qui l'exigeraient.
   * @param {string} address
   * @param {'LOCK'|'UNLOCK'} target
   */
  async _doLockCommand(address, target) {
    const lock = this.pairedLocks.get(address);
    if (lock === undefined) {
      console.log(`${target}: lock not in pairedLocks:`, address);
      return false;
    }
    const COMMAND_DEADLINE_MS = 45 * 1000;
    const MAX_ATTEMPTS = 3;
    const superseded = () => this._desiredState.get(address) !== target;
    const startedAt = Date.now();
    let holdingRadio = false;
    let deadline;
    try {
      await this._acquireUserRadio(address);
      holdingRadio = true;
      deadline = Date.now() + COMMAND_DEADLINE_MS;
      for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
        if (superseded()) {
          console.log(`${target} pour ${address} abandonné : remplacé par une commande plus récente`);
          return false;
        }
        if (Date.now() >= deadline) {
          console.warn(`${target} pour ${address} abandonné : échéance de ${COMMAND_DEADLINE_MS / 1000}s dépassée`);
          return false;
        }
        const fullConnect = attempt === MAX_ATTEMPTS;
        console.log(`Attempting ${target} (${attempt}/${MAX_ATTEMPTS}):`, address);
        const connected = await this._connectLock(lock, fullConnect, {
          skipDataRead: !fullConnect,
          radioHeld: holdingRadio,
          keepRadio: true,
          maxAttempts: 2,
          deadline
        });
        holdingRadio = this._mutexReleases.has(address);
        if (!connected) {
          console.log(`${target}: connect failed on attempt ${attempt}/${MAX_ATTEMPTS} for`, address);
          continue;
        }
        if (superseded()) {
          console.log(`${target} pour ${address} abandonné : remplacé par une commande plus récente`);
          return false;
        }
        const res = await this._tryLockCommand(lock, address, target, attempt);
        if (res === true) {
          console.log(`${target} OK pour ${address} en ${((Date.now() - startedAt) / 1000).toFixed(1)}s`);
          if (target === 'UNLOCK') this._scheduleAutoLockCheck(lock);
          else this._cancelAutoLockCheck(address);
          return true;
        }
      }
      console.log(`All ${target} attempts failed for`, address);
      return false;
    } finally {
      if (this._desiredState.get(address) === target) this._desiredState.delete(address);
      this._releaseConnect(address);
    }
  }

  /**
   * @returns {Promise<boolean>} true si la serrure a confirmé la commande
   */
  async _tryLockCommand(lock, address, target, attempt) {
    try {
      const op = target === 'LOCK' ? lock.lock() : lock.unlock();
      const res = await withTimeout(op, 15000, target.toLowerCase() + ' ' + address);
      console.log(`${target} result for`, address, ':', res);
      return res === true;
    } catch (error) {
      console.error(`${target} attempt ${attempt} error:`, error.message);
      return false;
    } finally {
      if (lock.isConnected()) await lock.disconnect().catch(() => {});
    }
  }

  /**
   * Après un déverrouillage avec auto-verrouillage actif, le SDK ne signale jamais la
   * refermeture : son timer est annulé par la déconnexion qui suit la commande. L'état HA
   * restait donc « déverrouillé » jusqu'à ce que le bit d'advertisement retombe ET qu'un
   * cycle de vérification passe. On programme une vérification juste après l'échéance.
   * @param {import('ttlock-sdk-js').TTLock} lock
   */
  _scheduleAutoLockCheck(lock) {
    const address = lock.getAddress();
    this._cancelAutoLockCheck(address);
    const autoLockTime = lock.autoLockTime;
    if (typeof autoLockTime !== 'number' || autoLockTime <= 0) return;
    const handle = setTimeout(() => {
      this._autoLockCheckTimers.delete(address);
      if (lock.lockedStatus !== LockedStatus.UNLOCKED) return;
      lock.statusUnverified = true;
      lock._lastStatusCheckFetch = 0;
      this._handleStatusUnverified(lock).catch((e) =>
        console.error('_handleStatusUnverified (auto-lock) error:', e.message)
      );
    }, autoLockTime * 1000 + 3000);
    if (typeof handle.unref === 'function') handle.unref();
    this._autoLockCheckTimers.set(address, handle);
  }

  _cancelAutoLockCheck(address) {
    const handle = this._autoLockCheckTimers.get(address);
    if (handle) {
      clearTimeout(handle);
      this._autoLockCheckTimers.delete(address);
    }
  }

  async _trySetAutoLock(lock, address, value, attempt) {
    try {
      const res = await withTimeout(lock.setAutoLockTime(value), 15000, 'setAutoLock ' + address);
      if (res !== false) this._cachedAutoLock.set(address, value);
      this.emit('lockUpdated', lock);
      if (lock.isConnected()) await lock.disconnect().catch(() => {});
      if (res === false) return { done: false };
      return { done: true, res };
    } catch (error) {
      console.error(`setAutoLock attempt ${attempt}/3 error:`, error.message);
      if (lock.isConnected()) await lock.disconnect().catch(() => {});
      return { done: false };
    }
  }

  async setAutoLock(address, value) {
    const lock = this.pairedLocks.get(address);
    if (lock === undefined) return false;
    try {
      for (let attempt = 1; attempt <= 3; attempt++) {
        if (!(await this._connectLock(lock))) {
          if (attempt < 3) {
            await sleep(5000);
            continue;
          }
          return false;
        }
        const { done, res } = await this._trySetAutoLock(lock, address, value, attempt);
        if (done) return res;
        if (attempt < 3) {
          this._releaseMutex(address);
          await sleep(5000);
        }
      }
      console.log('All setAutoLock attempts failed for', address);
      return false;
    } finally {
      this._releaseConnect(address);
    }
  }

  async getCredentials(address) {
    if (this._pendingCredentials.has(address)) {
      console.log('getCredentials already in progress for', address, '— reusing pending request');
      return this._pendingCredentials.get(address);
    }
    const promise = this._doGetCredentials(address);
    this._pendingCredentials.set(address, promise);
    try {
      return await promise;
    } finally {
      this._pendingCredentials.delete(address);
    }
  }

  async _doGetCredentials(address) {
    const lock = this.pairedLocks.get(address);
    if (lock === undefined) {
      return false;
    }

    const MAX_READ_ATTEMPTS = 3;

    if (!(await this._connectLock(lock))) {
      return false;
    }

    try {
      for (let readAttempt = 1; readAttempt <= MAX_READ_ATTEMPTS; readAttempt++) {
        if (readAttempt > 1) {
          console.warn(`getCredentials: retrying reads (attempt ${readAttempt}/${MAX_READ_ATTEMPTS})`);
          if (lock.adminAuth !== undefined) lock.adminAuth = false;
          if (lock.isConnected()) await lock.disconnect().catch(() => {});
          await sleep(1500);
          let reconnected = false;
          for (let attempt = 1; attempt <= 4; attempt++) {
            if (lock.isConnected() && lock.adminAuth) {
              reconnected = true;
              break;
            }
            const result = await this._connectAttempt(lock, address, true, attempt);
            if (result === true) {
              reconnected = true;
              break;
            }
            if (attempt < 4) await sleep(attempt * 1500);
          }
          if (!reconnected) {
            console.error('getCredentials: reconnect failed on retry', readAttempt);
            return false;
          }
        }

        const passcodes = lock.hasPassCode()
          ? await withTimeout(lock.getPassCodes(), 20000, 'getPassCodes ' + address).catch((e) => {
              console.error('getPassCodes:', e.message);
              return false;
            })
          : false;
        const cardsRaw = lock.hasICCard()
          ? await withTimeout(lock.getICCards(), 20000, 'getICCards ' + address).catch((e) => {
              console.error('getICCards:', e.message);
              return false;
            })
          : false;
        let cards = cardsRaw;
        if (Array.isArray(cardsRaw)) {
          for (const card of cardsRaw) card.alias = store.getCardAlias(card.cardNumber);
        }
        const fingersRaw = lock.hasFingerprint()
          ? await withTimeout(lock.getFingerprints(), 20000, 'getFingerprints ' + address).catch((e) => {
              console.error('getFingerprints:', e.message);
              return false;
            })
          : false;
        let fingers = fingersRaw;
        if (Array.isArray(fingersRaw)) {
          for (const f of fingersRaw) f.alias = store.getFingerAlias(f.fpNumber);
        }

        const allFailed = (lock.hasPassCode() ? passcodes === false : false) || (lock.hasICCard() ? cardsRaw === false : false) || (lock.hasFingerprint() ? fingersRaw === false : false);

        if (!allFailed) {
          return { passcodes, cards, fingers };
        }
        if (readAttempt >= MAX_READ_ATTEMPTS) {
          return false;
        }

        console.warn(`getCredentials: all reads failed (attempt ${readAttempt}/${MAX_READ_ATTEMPTS}) — will retry`);
      }
      return false;
    } finally {
      this._releaseConnect(address);
    }
  }

  async addPasscode(address, type, passCode, startDate, endDate) {
    const lock = this.pairedLocks.get(address);
    if (!lock?.hasPassCode()) return false;
    if (!(await this._connectLock(lock))) return false;
    try {
      console.log('[diag] addPasscode params', {
        type,
        startDate,
        endDate,
        passCodeLen: passCode?.length,
        connected: lock.isConnected()
      });
      let existing = null;
      try {
        existing = await withSessionTimeout(lock, lock.getPassCodes(), CREDENTIAL_OP_TIMEOUT_MS, 'getPassCodes before add ' + address);
        console.log('[diag] existing passcodes count:', Array.isArray(existing) ? existing.length : existing);
        if (Array.isArray(existing)) {
          const dup = existing.find((p) => String(p.newPassCode) === String(passCode));
          if (dup) console.warn('[diag] duplicate detected before add (type:', dup.type, ')');
        }
      } catch (e) {
        console.warn('[diag] pre-add getPassCodes failed:', e.message);
      }
      console.log('addPasscode → addPassCode', { type });

      const ok = await withSessionTimeout(lock, lock.addPassCode(type, passCode, startDate, endDate), CREDENTIAL_OP_TIMEOUT_MS, 'addPassCode ' + address);
      if (!ok) {
        const detail = lock.lastPasscodeError;
        console.error('[diag] addPassCode rejected by lock:', detail ? detail.message : '(no detail — likely admin login or BLE issue)', 'connected:', lock.isConnected());
        return false;
      }

      await sleep(1500);

      for (let readAttempt = 1; readAttempt <= 3; readAttempt++) {
        if (!lock.isConnected()) {
          console.warn(`addPasscode: lock disconnected after write — reconnecting for getPassCodes (attempt ${readAttempt}/3)`);
          if (lock.adminAuth !== undefined) lock.adminAuth = false;
          await sleep(1000);
          let reconnected = false;
          for (let attempt = 1; attempt <= 4; attempt++) {
            const result = await this._connectAttempt(lock, address, true, attempt);
            if (result === true) {
              reconnected = true;
              break;
            }
            if (attempt < 4) await sleep(attempt * 1500);
          }
          if (!reconnected) {
            console.error('addPasscode: reconnect failed — cannot refresh passcode list');
            return null;
          }
        }
        try {
          const passcodes = await withTimeout(lock.getPassCodes(), 15000, 'getPassCodes after add ' + address);
          console.log('[diag] getPassCodes after add:', Array.isArray(passcodes) ? passcodes.length : passcodes);
          if (Array.isArray(passcodes) && passcodes.length === 0 && readAttempt < 3) {
            console.warn(`addPasscode: getPassCodes returned empty (attempt ${readAttempt}/3) — retrying`);
            await sleep(2000);
            continue;
          }
          return passcodes;
        } catch (e) {
          console.warn(`addPasscode: getPassCodes attempt ${readAttempt}/3 failed:`, e.message);
          if (readAttempt >= 3) {
            console.error('addPasscode: all getPassCodes retries exhausted — returning null');
            return null;
          }
          await sleep(2000);
        }
      }
      return null;
    } catch (error) {
      console.error('addPasscode error:', error);
      return false;
    } finally {
      this._releaseConnect(address);
    }
  }

  async updatePasscode(address, type, oldPasscode, newPasscode, startDate, endDate) {
    const lock = this.pairedLocks.get(address);
    if (!lock?.hasPassCode()) return false;
    if (!oldPasscode || !newPasscode || !startDate || !endDate) {
      console.error('updatePasscode: missing required parameters', {
        type,
        hasOldPasscode: !!oldPasscode,
        hasNewPasscode: !!newPasscode,
        startDate,
        endDate
      });
      return false;
    }
    if (!(await this._connectLock(lock))) return false;
    try {
      console.log('updatePasscode → updatePassCode', { type });
      const ok = await withSessionTimeout(lock, lock.updatePassCode(type, oldPasscode, newPasscode, startDate, endDate), CREDENTIAL_OP_TIMEOUT_MS, 'updatePassCode ' + address);
      if (!ok) {
        const detail = lock.lastPasscodeError;
        if (detail) console.error('updatePasscode rejected by lock:', detail.message);
        return false;
      }
      return await withSessionTimeout(lock, lock.getPassCodes(), CREDENTIAL_OP_TIMEOUT_MS, 'getPassCodes after update ' + address);
    } catch (error) {
      console.error('updatePasscode error:', error);
      return false;
    } finally {
      this._releaseConnect(address);
    }
  }

  async deletePasscode(address, type, passCode) {
    const lock = this.pairedLocks.get(address);
    if (!lock?.hasPassCode()) return false;
    let deleteSucceeded = false;
    for (let attempt = 1; attempt <= 3; attempt++) {
      if (!(await this._connectLock(lock))) return deleteSucceeded ? null : false;
      try {
        if (!deleteSucceeded) {
          console.log(`deletePasscode attempt ${attempt}/3 — delete`, { type });
          const ok = await withSessionTimeout(lock, lock.deletePassCode(type, passCode), CREDENTIAL_OP_TIMEOUT_MS, 'deletePassCode ' + address);
          console.log('deletePassCode result:', ok);
          if (!ok) {
            const detail = lock.lastPasscodeError;
            if (detail) console.error('deletePasscode rejected by lock:', detail.message);
            if (!lock.isConnected() && attempt < 3) {
              console.warn('deletePasscode: disconnect during delete — retrying');
              continue;
            }
            return false;
          }
          deleteSucceeded = true;
        }
        console.log(`deletePasscode attempt ${attempt}/3 — getPassCodes`);
        const passcodes = await withSessionTimeout(lock, lock.getPassCodes(), CREDENTIAL_OP_TIMEOUT_MS, 'getPassCodes after delete ' + address).catch((e) => {
          console.error('deletePasscode getPassCodes:', e.message);
          return false;
        });
        if (passcodes === false) {
          if (attempt < 3) {
            console.warn('deletePasscode: getPassCodes failed — retrying');
            continue;
          }
          return null;
        }
        return passcodes;
      } catch (error) {
        console.error('deletePasscode error:', error);
        if (!lock.isConnected() && attempt < 3) continue;
        return deleteSucceeded ? null : false;
      } finally {
        this._releaseConnect(address);
      }
    }
    return deleteSucceeded ? null : false;
  }

  async addCard(address, startDate, endDate, alias) {
    const lock = this.pairedLocks.get(address);
    if (!lock?.hasICCard()) return false;
    if (!(await this._connectLock(lock))) return false;
    try {
      const card = await withSessionTimeout(lock, lock.addICCard(startDate, endDate), CREDENTIAL_OP_TIMEOUT_MS, 'addICCard ' + address);
      if (!card) return false;
      store.setCardAlias(card, alias);
      const cards = await withSessionTimeout(lock, lock.getICCards(), CREDENTIAL_OP_TIMEOUT_MS, 'getICCards after add ' + address);
      for (const c of cards) c.alias = store.getCardAlias(c.cardNumber);
      return cards;
    } catch (error) {
      console.error('addCard error:', error);
      return false;
    } finally {
      this._releaseConnect(address);
    }
  }

  async updateCard(address, card, startDate, endDate, alias) {
    const lock = this.pairedLocks.get(address);
    if (!lock?.hasICCard()) return false;
    if (!(await this._connectLock(lock))) return false;
    try {
      const ok = await withSessionTimeout(lock, lock.updateICCard(card, startDate, endDate), CREDENTIAL_OP_TIMEOUT_MS, 'updateICCard ' + address);
      if (!ok && ok !== '') return false;
      store.setCardAlias(card, alias);
      const cards = await withSessionTimeout(lock, lock.getICCards(), CREDENTIAL_OP_TIMEOUT_MS, 'getICCards after update ' + address);
      for (const c of cards) c.alias = store.getCardAlias(c.cardNumber);
      return cards;
    } catch (error) {
      console.error('updateCard error:', error);
      return false;
    } finally {
      this._releaseConnect(address);
    }
  }

  async deleteCard(address, card) {
    const lock = this.pairedLocks.get(address);
    if (!lock?.hasICCard()) return false;
    let deleteSucceeded = false;
    for (let attempt = 1; attempt <= 3; attempt++) {
      if (!(await this._connectLock(lock))) return deleteSucceeded ? null : false;
      try {
        if (!deleteSucceeded) {
          console.log(`deleteCard attempt ${attempt}/3 — delete`, { card });
          const ok = await withSessionTimeout(lock, lock.deleteICCard(card), CREDENTIAL_OP_TIMEOUT_MS, 'deleteICCard ' + address);
          console.log('deleteICCard result:', ok);
          if (!ok) {
            if (!lock.isConnected() && attempt < 3) {
              console.warn('deleteCard: disconnect during delete — retrying');
              continue;
            }
            return false;
          }
          store.deleteCardAlias(card);
          deleteSucceeded = true;
        }
        console.log(`deleteCard attempt ${attempt}/3 — getICCards`);
        const cards = await withSessionTimeout(lock, lock.getICCards(), CREDENTIAL_OP_TIMEOUT_MS, 'getICCards after delete ' + address).catch((e) => {
          console.error('deleteCard getICCards:', e.message);
          return false;
        });
        if (cards === false) {
          if (attempt < 3) {
            console.warn('deleteCard: getICCards failed — retrying');
            continue;
          }
          return null;
        }
        if (Array.isArray(cards)) {
          for (const c of cards) c.alias = store.getCardAlias(c.cardNumber);
        }
        return cards;
      } catch (error) {
        console.error('deleteCard error:', error);
        if (!lock.isConnected() && attempt < 3) continue;
        return deleteSucceeded ? null : false;
      } finally {
        this._releaseConnect(address);
      }
    }
    return deleteSucceeded ? null : false;
  }

  async addFinger(address, startDate, endDate, alias) {
    const lock = this.pairedLocks.get(address);
    if (!lock?.hasFingerprint()) return false;
    if (!(await this._connectLock(lock))) return false;
    try {
      const finger = await withSessionTimeout(lock, lock.addFingerprint(startDate, endDate), FINGERPRINT_ENROL_TIMEOUT_MS, 'addFingerprint ' + address);
      if (!finger) return false;
      store.setFingerAlias(finger, alias);
      const fingers = await withSessionTimeout(lock, lock.getFingerprints(), CREDENTIAL_OP_TIMEOUT_MS, 'getFingerprints after add ' + address);
      for (const f of fingers) f.alias = store.getFingerAlias(f.fpNumber);
      return fingers;
    } catch (error) {
      console.error('addFinger error:', error);
      return false;
    } finally {
      this._releaseConnect(address);
    }
  }

  async updateFinger(address, finger, startDate, endDate, alias) {
    const lock = this.pairedLocks.get(address);
    if (!lock?.hasFingerprint()) return false;
    if (!(await this._connectLock(lock))) return false;
    try {
      const ok = await withSessionTimeout(lock, lock.updateFingerprint(finger, startDate, endDate), CREDENTIAL_OP_TIMEOUT_MS, 'updateFingerprint ' + address);
      if (!ok && ok !== '') return false;
      store.setFingerAlias(finger, alias);
      const fingers = await withSessionTimeout(lock, lock.getFingerprints(), CREDENTIAL_OP_TIMEOUT_MS, 'getFingerprints after update ' + address);
      for (const f of fingers) f.alias = store.getFingerAlias(f.fpNumber);
      return fingers;
    } catch (error) {
      console.error('updateFinger error:', error);
      return false;
    } finally {
      this._releaseConnect(address);
    }
  }

  async deleteFinger(address, finger) {
    const lock = this.pairedLocks.get(address);
    if (!lock?.hasFingerprint()) return false;
    let deleteSucceeded = false;
    for (let attempt = 1; attempt <= 3; attempt++) {
      if (!(await this._connectLock(lock))) return deleteSucceeded ? null : false;
      try {
        if (!deleteSucceeded) {
          console.log(`deleteFinger attempt ${attempt}/3 — delete`, { finger });
          const ok = await withSessionTimeout(lock, lock.deleteFingerprint(finger), CREDENTIAL_OP_TIMEOUT_MS, 'deleteFingerprint ' + address);
          console.log('deleteFingerprint result:', ok);
          if (!ok) {
            if (!lock.isConnected() && attempt < 3) {
              console.warn('deleteFinger: disconnect during delete — retrying');
              continue;
            }
            return false;
          }
          store.deleteFingerAlias(finger);
          deleteSucceeded = true;
        }
        console.log(`deleteFinger attempt ${attempt}/3 — getFingerprints`);
        const fingers = await withSessionTimeout(lock, lock.getFingerprints(), CREDENTIAL_OP_TIMEOUT_MS, 'getFingerprints after delete ' + address).catch((e) => {
          console.error('deleteFinger getFingerprints:', e.message);
          return false;
        });
        if (fingers === false) {
          if (attempt < 3) {
            console.warn('deleteFinger: getFingerprints failed — retrying');
            continue;
          }
          return null;
        }
        if (Array.isArray(fingers)) {
          for (const f of fingers) f.alias = store.getFingerAlias(f.fpNumber);
        }
        return fingers;
      } catch (error) {
        console.error('deleteFinger error:', error);
        if (!lock.isConnected() && attempt < 3) continue;
        return deleteSucceeded ? null : false;
      } finally {
        this._releaseConnect(address);
      }
    }
    return deleteSucceeded ? null : false;
  }

  async _trySetAudio(lock, address, audio, attempt) {
    try {
      const sound = audio ? AudioManage.TURN_ON : AudioManage.TURN_OFF;
      const res = await withTimeout(lock.setLockSound(sound), 15000, 'setAudio ' + address);
      if (res !== false) this._cachedAudio.set(address, audio);
      this.emit('lockUpdated', lock);
      if (lock.isConnected()) await lock.disconnect().catch(() => {});
      if (res === false) return { done: false };
      return { done: true, res };
    } catch (error) {
      console.error(`setAudio attempt ${attempt}/3 error:`, error.message);
      if (lock.isConnected()) await lock.disconnect().catch(() => {});
      return { done: false };
    }
  }

  async setAudio(address, audio) {
    const lock = this.pairedLocks.get(address);
    if (!lock?.hasLockSound()) return false;
    try {
      for (let attempt = 1; attempt <= 3; attempt++) {
        if (!(await this._connectLock(lock))) {
          if (attempt < 3) {
            await sleep(5000);
            continue;
          }
          return false;
        }
        const { done, res } = await this._trySetAudio(lock, address, audio, attempt);
        if (done) return res;
        if (attempt < 3) {
          this._releaseMutex(address);
          await sleep(5000);
        }
      }
      console.log('All setAudio attempts failed for', address);
      return false;
    } finally {
      this._releaseConnect(address);
    }
  }

  async _tryCalibrateTime(lock, address, attempt) {
    try {
      await withTimeout(lock.calibrateTimeCommand(), 10000, 'calibrateTimeCommand ' + address);
      if (lock.isConnected()) await lock.disconnect().catch(() => {});
      return { done: true, res: true };
    } catch (error) {
      console.error(`calibrateTime attempt ${attempt}/3 error:`, error.message);
      if (lock.isConnected()) await lock.disconnect().catch(() => {});
      return { done: false };
    }
  }

  async calibrateTime(address) {
    const lock = this.pairedLocks.get(address);
    if (lock === undefined) return false;
    try {
      for (let attempt = 1; attempt <= 3; attempt++) {
        if (!(await this._connectLock(lock, true))) {
          if (attempt < 3) {
            await sleep(5000);
            continue;
          }
          return false;
        }
        const { done, res } = await this._tryCalibrateTime(lock, address, attempt);
        if (done) return res;
        if (attempt < 3) {
          this._releaseMutex(address);
          await sleep(5000);
        }
      }
      console.log('All calibrateTime attempts failed for', address);
      return false;
    } finally {
      this._releaseConnect(address);
    }
  }

  async _tryGetAudio(lock, address, attempt) {
    try {
      const sound = await withTimeout(lock.getLockSound(true), 15000, 'getAudio ' + address);
      const audio = sound === AudioManage.TURN_ON;
      if (sound === AudioManage.TURN_ON || sound === AudioManage.TURN_OFF) {
        this._cachedAudio.set(address, audio);
      }
      this.emit('lockUpdated', lock);
      if (lock.isConnected()) await lock.disconnect().catch(() => {});
      return { done: true, res: audio };
    } catch (error) {
      console.error(`getAudio attempt ${attempt}/3 error:`, error.message);
      if (lock.isConnected()) await lock.disconnect().catch(() => {});
      return { done: false };
    }
  }

  async getAudio(address) {
    const lock = this.pairedLocks.get(address);
    if (!lock?.hasLockSound()) return false;
    if (this._cachedAudio.has(address)) return this._cachedAudio.get(address);
    try {
      for (let attempt = 1; attempt <= 3; attempt++) {
        if (!(await this._connectLock(lock, false))) {
          if (attempt < 3) {
            await sleep(5000);
            continue;
          }
          return false;
        }
        const { done, res } = await this._tryGetAudio(lock, address, attempt);
        if (done) return res;
        if (attempt < 3) {
          this._releaseMutex(address);
          await sleep(5000);
        }
      }
      console.log('All getAudio attempts failed for', address);
      return false;
    } finally {
      this._releaseConnect(address);
    }
  }

  /**
   * Catégorie du SDK pour un recordType (avant les corrections de recordTypes.js).
   * @param {number} recordType
   * @returns {'LOCK'|'UNLOCK'|'FAILED'|'ALARM'|'OTHER'}
   */
  _sdkCategory(recordType) {
    if (LogOperateCategory.LOCK.includes(recordType)) return 'LOCK';
    if (LogOperateCategory.UNLOCK.includes(recordType)) return 'UNLOCK';
    if (LogOperateCategory.FAILED.includes(recordType)) return 'FAILED';
    if (LogOperateCategory.ALARM.includes(recordType)) return 'ALARM';
    return 'OTHER';
  }

  _enrichOperation(operation) {
    operation.recordTypeName = getRecordTypeName(operation.recordType, store.getLanguage(), LogOperateNames);
    operation.recordTypeCategory = resolveCategory(operation.recordType, this._sdkCategory(operation.recordType));
    if (operation.password !== undefined) {
      if (LogOperateCategory.IC.includes(operation.recordType)) {
        operation.passwordName = store.getCardAlias(operation.password);
      } else if (LogOperateCategory.FINGERPRINT.includes(operation.recordType)) {
        operation.passwordName = store.getFingerAlias(operation.password);
      }
    }
    return operation;
  }

  /**
   * Journal en mémoire (cache SDK) d'une serrure appairée, enrichi comme
   * getPersistedOperationLog. Plus frais que le journal persisté juste après une
   * lecture : la persistance (dataUpdated → store.setLockData) peut ne pas être passée.
   * @param {string} address
   * @returns {Array}
   */
  getLiveOperationLog(address) {
    const lock = this.pairedLocks.get(address);
    if (!lock || !Array.isArray(lock.operationLog)) return [];
    return lock.operationLog
      .filter(Boolean)
      .map((op) => this._enrichOperation(structuredClone(op)));
  }

  /**
   * Journal d'opérations persisté dans lockData.json, sans aucune connexion BLE.
   * Cloné avant enrichissement pour ne pas polluer store.lockData (saveData()
   * réécrirait sinon recordTypeName/recordTypeCategory/passwordName sur disque).
   * @param {string} address
   * @returns {Array}
   */
  getPersistedOperationLog(address) {
    const entry = store.getLockData().find((e) => e && e.address === address);
    if (!entry || !Array.isArray(entry.operationLog)) return [];
    return entry.operationLog
      .filter(Boolean)
      .map((op) => this._enrichOperation(structuredClone(op)));
  }

  async getOperationLog(address, reload = false) {
    const lock = this.pairedLocks.get(address);
    if (lock === undefined) return false;
    if (!(await this._connectLock(lock, false))) {
      return false;
    }
    lock._manualOplogRunning = true;
    lock._manualOplogAborted = false;
    try {
      if (reload) lock.newEvents = true;
      const startedAt = Date.now();
      console.log('getOperationLog: starting full fetch for', address, reload ? '(reload)' : '');
      const OPLOG_TIMEOUT_MS = 120000;
      let timeoutHandle;
      const operationsPromise = lock.getOperationLog(true, false, { maxDurationMs: OPLOG_TIMEOUT_MS - 10000 });
      const timeoutPromise = new Promise((_, reject) => {
        timeoutHandle = setTimeout(async () => {
          console.warn(`getOperationLog: timeout après ${OPLOG_TIMEOUT_MS / 1000}s pour ${address} — déconnexion forcée`);
          if (lock.isConnected()) await lock.disconnect().catch(() => {});
          await new Promise((r) => setTimeout(r, 1000));
          reject(new Error(`BLE timeout (getOperationLog ${address})`));
        }, OPLOG_TIMEOUT_MS);
      });
      let rawOps;
      try {
        rawOps = await Promise.race([operationsPromise, timeoutPromise]);
      } finally {
        clearTimeout(timeoutHandle);
      }
      const operations = structuredClone(rawOps).filter(Boolean);
      console.log(`getOperationLog: ${operations.length} entries for ${address} in ${Date.now() - startedAt}ms`);
      if (lock._lastProcessedRecordNumber === undefined) {
        lock._lastProcessedRecordNumber = store.getLastProcessedRecord(address);
      }
      if (lock._lastProcessedDate === undefined) {
        lock._lastProcessedDate = store.getLastProcessedDate(address);
      }
      const { lastRecord, lastDate } = selectNewOperations(operations, latestOperation(operations), {
        lastRecord: lock._lastProcessedRecordNumber,
        lastDate: lock._lastProcessedDate
      });
      lock._lastProcessedRecordNumber = lastRecord;
      lock._lastProcessedDate = lastDate;
      store.setLastProcessedRecord(address, lastRecord);
      store.setLastProcessedDate(address, lastDate);
      return operations.map((op) => this._enrichOperation(op));
    } catch (error) {
      if (lock._manualOplogAborted) {
        console.log(`getOperationLog [${address}]: rafraîchissement interrompu pour une commande utilisateur`);
      } else if (error?.message?.includes('No response to checkAdmin')) {
        console.warn(`getOperationLog [${address}]: authentification admin BLE échouée — serrure hors portée ou occupée`);
      } else {
        console.error(`getOperationLog [${address}] error:`, error.message);
      }
      return false;
    } finally {
      lock._manualOplogRunning = false;
      this._releaseConnect(address);
    }
  }

  async resetLock(address) {
    const lock = this.pairedLocks.get(address);
    if (lock === undefined) return false;
    if (!(await this._connectLock(lock))) return false;
    try {
      const res = await withSessionTimeout(lock, lock.resetLock(), CREDENTIAL_OP_TIMEOUT_MS, 'resetLock ' + address);
      if (res) {
        store.setLastProcessedRecord(address, 0);
        store.setLastProcessedDate(address, 0);
        lock.removeAllListeners();
        this.pairedLocks.delete(address);
        this._lastSeen.delete(address);
        this._offlineLocks.delete(address);
        this.emit('lockUnpaired', lock);
        this.emit('lockListChanged');
      }
      return res;
    } catch (error) {
      console.error(error);
      return false;
    } finally {
      this._releaseConnect(address);
    }
  }

  /**
   * Acquire the BLE radio. Serializes globally across ALL locks: a single BLE adapter can
   * only sustain one GATT connection at a time, so connects to different addresses must not
   * overlap (they collide and both fail). Returns a release function. Callers must always
   * invoke it (typically via try/finally), even on error — a missed release stalls every
   * lock, not just this one.
   *
   * The per-address `_bleMutex` entry is kept for the existing book-keeping/guards
   * (`isLockBusy`, the `_bleMutex.size > 0` monitor-restart checks): with global
   * serialization the map holds at most one entry, so `size > 0` still means "radio busy".
   * @param {string} address
   * @returns {Promise<() => void>}
   */
  async _acquireMutex(address) {
    const prev = this._radioChain;
    let releaseRadio;
    const myTurn = new Promise((r) => (releaseRadio = r));
    this._radioChain = prev.then(() => myTurn);
    await prev.catch(() => {});
    let release;
    const promise = new Promise((r) => (release = r));
    this._bleMutex.set(address, promise);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      if (this._bleMutex.get(address) === promise) {
        this._bleMutex.delete(address);
      }
      release();
      releaseRadio();
    };
  }

  /**
   * True if a BLE op is currently in flight on this lock (mutex held).
   * @param {string} address
   */
  isLockBusy(address) {
    return this._bleMutex.has(address) || this.waitingForConnect.has(address);
  }

  getCachedAudio(address) {
    return this._cachedAudio.get(address);
  }

  getCachedAutoLock(address) {
    return this._cachedAutoLock.get(address);
  }

  /**
   * Wait for an in-progress BLE connect to finish before attempting our own.
   * @param {import('ttlock-sdk-js').TTLock} lock
   * @param {string} address
   * @returns {Promise<boolean>} true if already connected after waiting
   */
  async _waitForConnecting(lock, address) {
    if (!lock.connecting) return false;
    console.log('Connect in progress, waiting for', address);
    let wait = 200;
    while (lock.connecting && wait > 0) {
      await sleep(100);
      wait--;
    }
    return lock.isConnected();
  }

  /**
   * Run macro_adminLogin after a successful connect(false).
   * @param {import('ttlock-sdk-js').TTLock} lock
   * @param {string} address
   * @param {number} attempt current attempt number (1–3)
   * @returns {Promise<'ok'|'retry'|'abort'>}
   */
  async _doAdminLogin(lock, address, attempt) {
    if (!lock.isConnected()) {
      console.warn('Lock already disconnected before macro_adminLogin', address, '— retrying connect');
      return attempt < 4 ? 'retry' : 'abort';
    }
    const adminOk = await lock.macro_adminLogin(3, 800).catch((e) => {
      const noResponse = e.message?.includes('No response to checkAdmin');
      console.warn(
        `[${address}] Admin login BLE échoué — ${noResponse
          ? 'serrure hors portée ou occupée (pas de réponse au checkAdmin)'
          : e.message}`
      );
      return false;
    });
    if (!adminOk && !lock.isConnected()) {
      console.warn('macro_adminLogin disconnected lock', address, '— retrying connect');
      return attempt < 4 ? 'retry' : 'abort';
    }
    if (!adminOk) {
      console.warn('macro_adminLogin returned false for', address, '— retrying connect');
      return attempt < 4 ? 'retry' : 'abort';
    }
    return 'ok';
  }

  /**
   * Perform one connect(false) attempt, including optional admin login.
   * @param {import('ttlock-sdk-js').TTLock} lock
   * @param {string} address
   * @param {boolean} needsAdmin
   * @param {number} attempt current attempt number (1–3)
   * @returns {Promise<true|'retry'|false>}
   */
  async _connectAttempt(lock, address, needsAdmin, attempt, skipDataRead = false, timeoutMs = 28000) {
    try {
      console.log(`Connect attempt ${attempt}/4 to ${address}${skipDataRead ? ' (rapide)' : ''}`);
      const res = await withTimeout(lock.connect(skipDataRead), timeoutMs, 'connect ' + address);
      if (!res) {
        if (lock.connecting) {
          let wait = 30;
          while (lock.connecting && wait > 0) {
            await sleep(100);
            wait--;
          }
        }
        console.log(`Connect attempt ${attempt}/4 failed (returned false)`);
        this._resetGatewayConnectState(lock);
        return false;
      }
      console.log('Connected to', address);
      if (needsAdmin) await sleep(300);
      if (!lock.isConnected()) {
        console.warn('Lock self-disconnected right after onConnected', address, '— retrying');
        return attempt < 4 ? 'retry' : false;
      }
      if (needsAdmin) {
        lock.adminAuth = false;
        const adminResult = await this._doAdminLogin(lock, address, attempt);
        if (adminResult === 'retry') {
          if (lock.isConnected()) await lock.disconnect().catch(() => {});
          return 'retry';
        }
        if (adminResult === 'abort') return false;
      }
      if (!lock.isConnected()) {
        console.warn('Lock disconnected just after adminLogin', address, '— retrying');
        return attempt < 4 ? 'retry' : false;
      }
      return true;
    } catch (error) {
      console.error(`Connect attempt ${attempt}/4 error:`, error.message);
      if (lock.adminAuth !== undefined) lock.adminAuth = false;
      await this._abandonConnect(lock);
      return false;
    }
  }

  /**
   * Nettoyage après un connect() abandonné par un timeout côté add-on : attend (borné) que
   * le SDK sorte de son état `connecting`, puis coupe toute session ouverte entre-temps.
   * @param {import('ttlock-sdk-js').TTLock} lock
   */
  async _abandonConnect(lock) {
    let wait = 50;
    while (lock.connecting && wait-- > 0) await sleep(100);
    if (lock.isConnected()) await lock.disconnect().catch(() => {});
    this._resetGatewayConnectState(lock);
  }

  /**
   * Stop the BLE scan and wait up to 3 s for it to settle.
   * @returns {Promise<boolean>} true if scan stopped, false if it timed out.
   */
  async _stopScanForOp() {
    console.log('Stopping BLE scan for user op');
    await this.stopScan();
    let wait = 30;
    while (this.scanning && wait-- > 0) await sleep(100);
    if (this.scanning) {
      console.warn('BLE scan did not stop in time');
      return false;
    }
    return true;
  }

  /**
   * @param {import('ttlock-sdk-js').TTLock} lock
   * @param {boolean} [needsAdmin=true] - Whether this operation requires macro_adminLogin.
   *   Pass false for read-only operations (getOperationLog, calibrateTime) that work
   *   without admin auth — avoids an unnecessary checkAdminCommand that causes some lock
   *   firmware to disconnect immediately after the connect(false) handshake.
   */
  /**
   * Prend la radio pour une opération utilisateur (tenue ensuite via _mutexReleases, rendue par
   * _releaseMutex/_releaseConnect). Priorité utilisateur : les tâches de fond qui attendent la
   * radio s'effacent, une lecture automatique du journal est écourtée (le probe s'arrête à la
   * sonde suivante) et un rafraîchissement manuel du journal est interrompu — il pouvait
   * tenir la radio près de deux minutes (lecture complète de plusieurs centaines d'entrées).
   * @param {string} address
   */
  async _acquireUserRadio(address) {
    this._userOpsWaiting++;
    for (const other of this.pairedLocks.values()) {
      if (other._processingOperationLog && !other._oplogAbandoned) {
        console.log('Lecture du journal de', other.getAddress(), 'écourtée pour une commande utilisateur');
        other._oplogAbandoned = true;
      }
      if (other._manualOplogRunning && !other._manualOplogAborted) {
        console.log('Rafraîchissement du journal de', other.getAddress(), 'interrompu pour une commande utilisateur');
        other._manualOplogAborted = true;
        if (other.isConnected()) other.disconnect().catch(() => {});
      }
    }
    let release;
    try {
      release = await this._acquireMutex(address);
    } finally {
      this._userOpsWaiting--;
    }
    this._mutexReleases.set(address, release);
  }

  async _connectLock(lock, needsAdmin = true, opts = {}) {
    const { skipDataRead = false, radioHeld = false, keepRadio = false, maxAttempts = 4, deadline = Infinity } = opts;
    const address = lock.getAddress();
    if (this.connectRetryTimers.has(address)) {
      clearTimeout(this.connectRetryTimers.get(address));
      this.connectRetryTimers.delete(address);
    }
    this.connectQueue.delete(address);
    if (this.gateway === 'noble' && this._esp32RebootPending) {
      const deadline = Date.now() + 25000;
      while (this._esp32RebootPending && Date.now() < deadline) {
        await sleep(200);
      }
      if (this._esp32RebootPending) {
        console.warn(`ESP32 en cours de redémarrage — connexion à ${address} différée`);
        return false;
      }
    }
    if (this.gateway === 'noble' && this.gatewayStatus === 'disconnected') {
      if (!(await this._waitForGatewayReady(6000))) {
        console.warn(`Gateway noble déconnecté — connexion à ${address} abandonnée (réessai automatique à la reconnexion).`);
        return false;
      }
    }
    if (!radioHeld || !this._mutexReleases.has(address)) {
      await this._acquireUserRadio(address);
    }
    this.waitingForConnect.add(address);
    const giveUp = () => {
      this.waitingForConnect.delete(address);
      if (!keepRadio) this._releaseMutex(address);
      return false;
    };
    if (this.scanning) {
      if (!(await this._stopScanForOp())) {
        return giveUp();
      }
    }
    if (lock.isConnected() && (!needsAdmin || lock.adminAuth)) return true;
    if ((await this._waitForConnecting(lock, address)) && (!needsAdmin || lock.adminAuth)) return true;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      if (lock.isConnected() && (!needsAdmin || lock.adminAuth)) return true;
      if (this.gateway === 'noble' && this.gatewayStatus === 'disconnected') {
        console.warn(`Gateway noble déconnecté pendant la connexion à ${address} — arrêt des tentatives.`);
        break;
      }
      const remaining = deadline - Date.now();
      if (remaining < 5000) break;
      const result = await this._connectAttempt(lock, address, needsAdmin, attempt, skipDataRead, Math.min(28000, remaining));
      if (result === true) return true;
      if (attempt < maxAttempts) await sleep(Math.min(attempt * 2000, Math.max(0, deadline - Date.now() - 5000)));
    }
    console.log('All connect attempts failed for', address);
    return giveUp();
  }

  /**
   * Release the per-address mutex if held. Idempotent — safe to call multiple times.
   * @param {string} address
   */
  _releaseMutex(address) {
    const release = this._mutexReleases.get(address);
    if (release) {
      this._mutexReleases.delete(address);
      release();
    }
  }

  /**
   * Persist current feature flags for a lock into deviceInfoData.
   * Only triggers a disk write when something changed (store deduplicates).
   * Safe to call after connect(false) or connect(true) — connect(true) does not
   * clear feature flags, so the stored values remain accurate.
   * @param {import('ttlock-sdk-js').TTLock} lock
   */
  _saveLockFeatures(lock) {
    store.setLockFeatures(lock.getAddress(), {
      hasAutoLock: lock.hasAutolock(),
      hasPasscode: lock.hasPassCode(),
      hasCard: lock.hasICCard(),
      hasFinger: lock.hasFingerprint(),
      hasAudio: lock.hasLockSound()
    });
  }

  /**
   * Populate the audio / auto-lock caches from values the SDK already fetched during
   * onConnected (lock.autoLockTime is restored from lockData.json or read once; lock.lockSound
   * is read via audioManageCommand). STRICTLY non-BLE — plain property reads only — so it honors
   * the cache-only contract of Lock.fromTTLock. Without this, fromTTLock reads empty caches and
   * the UI shows neither setting until the user triggers calibrate/getAudio/setAudio.
   * @param {import('ttlock-sdk-js').TTLock} lock
   */
  _cacheLockSettings(lock) {
    const address = lock.getAddress();
    if (lock.hasAutolock() && typeof lock.autoLockTime === 'number' && lock.autoLockTime >= 0) {
      this._cachedAutoLock.set(address, lock.autoLockTime);
    }
    if (lock.hasLockSound() && (lock.lockSound === AudioManage.TURN_ON || lock.lockSound === AudioManage.TURN_OFF)) {
      this._cachedAudio.set(address, lock.lockSound === AudioManage.TURN_ON);
    }
  }

  _releaseConnect(address) {
    this.waitingForConnect.delete(address);
    if (!this.scanning) {
      const lock = this.pairedLocks.get(address);
      if (lock) {
        if (!lock.isConnected()) {
          this.client.startMonitor();
        }
        this.emit('lockUpdated', lock);
      }
    }
    this._releaseMutex(address);
  }

  async _onScanStarted() {
    this.scanning = true;
    console.log('BLE Scan started');
    this.emit('scanStart');
  }

  async _onScanStopped() {
    this.scanning = false;
    console.log('BLE Scan stopped');
    console.log('Refreshing paired locks');
    if (this.connectQueue.size > 0) {
      await sleep(1000);
    }
    for (let [address, lock] of this.connectQueue) {
      console.log('Auto connect to', address);
      const release = await this._acquireMutex(address);
      try {
        if (!this.connectQueue.has(address) || this._userOpsWaiting > 0) continue;
        const result = await lock.connect(false);
        if (result === true) {
          this.connectQueue.delete(address);
          if (lock.isConnected() && !this.waitingForConnect.has(address)) {
            await lock.disconnect().catch(() => {});
          }
          console.log('Successful connect attempt to paired lock', address);
        } else {
          console.log('Unsuccessful connect attempt to paired lock', address);
          this._resetGatewayConnectState(lock);
        }
      } catch (error) {
        console.error('Auto connect error for', address, ':', error.message);
      } finally {
        release();
      }
    }

    this.emit('scanStop');
    setTimeout(() => {
      if (this._bleMutex.size > 0) return;
      this.client.startMonitor();
    }, 200);
  }

  /**
   * Handle the initial BLE connect for a newly-discovered paired lock (while monitoring).
   * Adds to connectQueue, acquires mutex, connects(false), then processes or disconnects.
   * @param {import('ttlock-sdk-js').TTLock} lock
   */
  async _connectPairedLockOnFound(lock) {
    this.connectQueue.set(lock.getAddress(), lock);
    const release = await this._acquireMutex(lock.getAddress());
    try {
      const result = await lock.connect(false).catch((error) => {
        console.warn('Initial connect error for', lock.getAddress(), ':', error.message);
        return false;
      });
      if (result === true) {
        console.log('Successful connect attempt to paired lock', lock.getAddress());
        lock._initialConnectFailures = 0;
        this.connectQueue.delete(lock.getAddress());
        if (lock.isConnected()) {
          if (this.waitingForConnect.has(lock.getAddress())) {
            await lock.disconnect().catch(() => {});
          } else {
            await this._processOperationLog(lock);
            await lock.disconnect().catch(() => {});
          }
        }
      } else {
        console.log('Unsuccessful connect attempt to paired lock', lock.getAddress());
        this._resetGatewayConnectState(lock);
        this._onInitialConnectFailure(lock);
      }
    } finally {
      release();
    }
  }

  /**
   * Register and optionally connect a newly-seen paired lock.
   * @param {import('ttlock-sdk-js').TTLock} lock
   */
  async _handlePairedLockDiscovered(lock) {
    lock.statusUnverified = true;
    this._bindLockEvents(lock);
    this.pairedLocks.set(lock.getAddress(), lock);
    console.log('Discovered paired lock:', lock.getAddress());
    if (this.client.isMonitoring()) {
      await sleep(1000);
      await this._connectPairedLockOnFound(lock);
    } else {
      this.connectQueue.set(lock.getAddress(), lock);
    }
  }

  /**
   *
   * @param {import('ttlock-sdk-js').TTLock} lock
   */
  async _onFoundLock(lock) {
    let listChanged = false;
    if (lock.isPaired()) {
      if (!this.pairedLocks.has(lock.getAddress())) {
        await this._handlePairedLockDiscovered(lock);
        listChanged = true;
      }
    } else if (lock.isInitialized()) {
      console.log('Discovered unknown lock:', lock.toJSON());
    } else if (!this.newLocks.has(lock.getAddress())) {
      console.log('Discovered new lock:', lock.toJSON());
      this.newLocks.set(lock.getAddress(), lock);
      listChanged = true;
      if (this.client.isScanning()) {
        console.log('New lock found, stopping scan');
        await this.stopScan();
      }
    }
    if (listChanged) this.emit('lockListChanged');
  }

  async _onUpdatedLockData() {
    store.setLockData(this.client.getLockData());
  }

  /**
   * Record BLE contact (raw advertisement or a successful connect) for a lock, and
   * clear its offline flag — emitting `lockOnline` — if the reachability watchdog had
   * previously marked it unreachable.
   * @param {import('ttlock-sdk-js').TTLock} lock
   */
  _touchLastSeen(lock) {
    const address = lock.getAddress();
    this._lastSeen.set(address, Date.now());
    if (this._offlineLocks.delete(address)) {
      console.log('[Availability] Lock back in range:', address);
      this.emit('lockOnline', lock);
    }
  }

  /**
   * Periodically mark paired locks unreachable when no BLE contact has been seen
   * within the configurable timeout. Nothing in the codebase ever flipped the
   * per-lock MQTT availability topic to 'offline' before this — a lock going out of
   * range or dying kept its retained 'online' payload forever, so Home Assistant
   * showed stale battery/rssi/state values as permanently available. Timeout is set
   * via the addon option `lock_offline_timeout` (minutes, env LOCK_OFFLINE_TIMEOUT),
   * default 15 — matches the `oplog_cooldown` env-driven-option pattern already used
   * for _handleNewEventsUpdate.
   *
   * Skips locks with a BLE operation in flight (isLockBusy/waitingForConnect) so a
   * long read (e.g. the 120 s getOperationLog timeout) never gets mistaken for
   * unreachability. Skips the whole pass when the radio is not actually listening
   * (gateway down / monitor dead): no advertisement reaches ANY lock in that state, so
   * marking them offline would report a range problem that doesn't exist.
   */
  _startLockOfflineWatchdog() {
    if (this._lockOfflineWatchdog) return;
    const CHECK_INTERVAL_MS = 60 * 1000;
    this._lockOfflineWatchdog = setInterval(() => {
      const timeoutMs = envInt('LOCK_OFFLINE_TIMEOUT', 15, 1) * 60 * 1000;
      const now = Date.now();
      const radioListening =
        (this.gateway !== 'noble' || this.gatewayStatus === 'connected') &&
        this.client?.isMonitoring?.() === true;
      if (!radioListening) {
        if (this._bleMutex.size > 0 || this.waitingForConnect.size > 0) return;
        for (const address of this.pairedLocks.keys()) {
          if (this._lastSeen.has(address)) this._lastSeen.set(address, now);
        }
        return;
      }
      for (const [address, lock] of this.pairedLocks) {
        if (this.isLockBusy(address) || this._offlineLocks.has(address)) continue;
        const lastSeen = this._lastSeen.get(address);
        if (lastSeen === undefined || now - lastSeen <= timeoutMs) continue;
        this._offlineLocks.add(address);
        console.warn(`[Availability] Lock ${address} unreachable for ${Math.round((now - lastSeen) / 1000)}s — marking offline`);
        this.emit('lockOffline', lock);
      }
    }, CHECK_INTERVAL_MS);
    if (typeof this._lockOfflineWatchdog.unref === 'function') {
      this._lockOfflineWatchdog.unref();
    }
  }

  /**
   *
   * @param {import('ttlock-sdk-js').TTLock} lock
   */
  _bindLockEvents(lock) {
    lock.on('connected', this._onLockConnected.bind(this));
    lock.on('disconnected', this._onLockDisconnected.bind(this));
    lock.on('locked', this._onLockLocked.bind(this));
    lock.on('unlocked', this._onLockUnlocked.bind(this));
    lock.on('updated', this._onLockUpdated.bind(this));
    lock.on('scanICStart', () => this.emit('lockCardScan', lock));
    lock.on('scanFRStart', () => this.emit('lockFingerScan', lock));
    lock.on('scanFRProgress', () => this.emit('lockFingerScanProgress', lock));
    if (lock.device && typeof lock.device.on === 'function') {
      lock.device.on('updated', () => {
        this._touchLastSeen(lock);
        if (lock.statusUnverified) {
          this._handleStatusUnverified(lock).catch((e) =>
            console.error('_handleStatusUnverified error:', e.message)
          );
        }
      });
    }
    this._touchLastSeen(lock);
  }

  /**
   *
   * @param {import('ttlock-sdk-js').TTLock} lock
   */
  async _onLockConnected(lock) {
    if (lock.isPaired()) {
      this.pairedLocks.set(lock.getAddress(), lock);
      this._touchLastSeen(lock);
      this._lastDisconnectAt.delete(lock.getAddress());
      console.log('Connected to paired lock ' + lock.getAddress());
      if (!this.waitingForConnect.has(lock.getAddress()) && !store.getDeviceInfo(lock.getAddress())) {
        try {
          const deviceInfo = await lock.macro_readAllDeviceInfo();
          if (deviceInfo) {
            lock.deviceInfo = deviceInfo;
            store.setDeviceInfo(lock.getAddress(), deviceInfo);
            console.log('Persisted deviceInfo (migration) for', lock.getAddress(), ':', deviceInfo.firmwareRevision);
          }
        } catch (err) {
          console.error('Failed to read deviceInfo for', lock.getAddress(), ':', err.message);
        }
      }
      this._saveLockFeatures(lock);
      this._cacheLockSettings(lock);
      this.emit('lockConnected', lock);
    } else {
      console.log('Connected to new lock ' + lock.getAddress());
    }
  }

  /**
   * Schedule a connect(false) retry for a lock still in connectQueue.
   * Deduplication: if a timer is already pending/running for this address, does nothing.
   * On failure, reschedules itself so the lock eventually completes initialization.
   * @param {import('ttlock-sdk-js').TTLock} lock
   */
  _scheduleRetry(lock) {
    const address = lock.getAddress();
    if (this.connectRetryTimers.has(address)) return;
    const failures = lock._initialConnectFailures || 0;
    const delay = Math.min(5000 * 2 ** Math.max(failures - 1, 0), 5 * 60 * 1000);
    console.log('Initial connect failed for', address, `— retrying connect in ${Math.round(delay / 1000)}s`);
    const handle = setTimeout(async () => {
      console.log('Retrying initial connect for', address);
      const release = await this._acquireMutex(address);
      let succeeded = false;
      let attempted = false;
      try {
        if (this._userOpsWaiting > 0 || !this.connectQueue.has(address)) return;
        attempted = true;
        succeeded = (await lock.connect(false).catch((error) => {
          console.warn('Retry connect error for', address, ':', error.message);
          return false;
        })) === true;
        if (succeeded) {
          console.log('Retry connect succeeded for', address);
          lock._initialConnectFailures = 0;
          this.connectQueue.delete(address);
          if (lock.isConnected() && !this.waitingForConnect.has(address)) {
            await this._processOperationLog(lock);
            await lock.disconnect().catch(() => {});
          }
        } else {
          console.log('Retry connect failed for', address);
          this._resetGatewayConnectState(lock);
        }
      } finally {
        this.connectRetryTimers.delete(address);
        release();
      }
      if (succeeded) return;
      if (attempted) this._onInitialConnectFailure(lock);
      if (this.connectQueue.has(address)) {
        this._scheduleRetry(lock);
      }
      if (!this.scanning && this._bleMutex.size === 0 && this.waitingForConnect.size === 0) {
        this.client.startMonitor();
      }
    }, delay);
    if (typeof handle.unref === 'function') handle.unref();
    this.connectRetryTimers.set(address, handle);
  }

  /**
   * Comptabilise un échec de connexion initiale. Après 3 échecs d'affilée en mode passerelle,
   * redémarre l'ESP32 (au plus une fois toutes les 15 min) : c'est ce qui débloque une
   * passerelle dont la pile BLE ne répond plus aux connexions alors que le WebSocket est
   * vivant (observé : échecs en boucle jusqu'au redémarrage manuel). Après 8 échecs, la
   * serrure sort de la file : les chemins pilotés par les publicités (journal, vérification
   * d'état) et les commandes utilisateur la reconnecteront d'eux-mêmes.
   * @param {import('ttlock-sdk-js').TTLock} lock
   */
  _onInitialConnectFailure(lock) {
    const address = lock.getAddress();
    lock._initialConnectFailures = (lock._initialConnectFailures || 0) + 1;
    const failures = lock._initialConnectFailures;
    const REBOOT_AFTER = 3;
    const REBOOT_COOLDOWN_MS = 15 * 60 * 1000;
    if (
      this.gateway === 'noble' &&
      failures === REBOOT_AFTER &&
      Date.now() - this._lastAutoEsp32RebootAt > REBOOT_COOLDOWN_MS
    ) {
      this._lastAutoEsp32RebootAt = Date.now();
      console.warn(`[Gateway] ${failures} échecs de connexion consécutifs à ${address} — redémarrage automatique de l'ESP32`);
      this.rebootEsp32().catch((error) => console.warn('[Gateway] Redémarrage automatique échoué:', error.message));
    }
    if (failures >= 8 && this.connectQueue.delete(address)) {
      console.warn(`Connexion initiale à ${address} abandonnée après ${failures} échecs — reprise sur la prochaine activité de la serrure`);
    }
  }

  /**
   *
   * @param {import('ttlock-sdk-js').TTLock} lock
   */
  async _onLockDisconnected(lock) {
    const address = lock.getAddress();
    const previous = this._lastDisconnectAt.get(address);
    this._lastDisconnectAt.set(address, Date.now());
    if (previous !== undefined && Date.now() - previous < 1000) return;
    console.log('Disconnected from lock ' + address);
    if (this.waitingForConnect.has(address)) {
      return;
    }
    if (this.connectQueue.has(address)) {
      if (this.connectRetryTimers.has(address)) {
        return;
      }
      this._scheduleRetry(lock);
      return;
    }
    if (this._bleMutex.has(address)) {
      return;
    }
    this.client.startMonitor();
    this.emit('lockUpdated', lock);
  }

  /**
   *
   * @param {import('ttlock-sdk-js').TTLock} lock
   */
  async _onLockLocked(lock) {
    this.emit('lockLock', lock);
  }

  /**
   *
   * @param {import('ttlock-sdk-js').TTLock} lock
   */
  async _onLockUnlocked(lock) {
    this.emit('lockUnlock', lock);
  }

  /**
   * Handle the newEvents branch of _onLockUpdated.
   * Connects (skipDataRead=true), reads the operation log, then disconnects.
   * Includes cooldown guard and deferred-reset timer to avoid BLE spam.
   * @param {import('ttlock-sdk-js').TTLock} lock
   */
  async _handleNewEventsUpdate(lock) {
    const OPLOG_COOLDOWN_MS = envInt('OPLOG_COOLDOWN', 60, 5) * 1000;
    if (lock._newEventsCooldownUntil && Date.now() < lock._newEventsCooldownUntil) {
      if (!lock._newEventsResetTimer) {
        lock._newEventsResetTimer = setTimeout(() => {
          lock._newEventsResetTimer = null;
          lock.newEvents = false;
        }, lock._newEventsCooldownUntil - Date.now());
      }
      return;
    }
    if (lock._lastOperationLogFetch && Date.now() - lock._lastOperationLogFetch < OPLOG_COOLDOWN_MS) {
      if (!lock._newEventsResetTimer) {
        const remaining = OPLOG_COOLDOWN_MS - (Date.now() - lock._lastOperationLogFetch);
        lock._newEventsResetTimer = setTimeout(() => {
          lock._newEventsResetTimer = null;
          lock.newEvents = false;
        }, remaining);
      }
      return;
    }
    if (lock.isConnected() || lock._processingOperationLog || this.waitingForConnect.has(lock.getAddress())) return;
    if (lock._newEventsResetTimer) {
      clearTimeout(lock._newEventsResetTimer);
      lock._newEventsResetTimer = null;
    }
    const release = await this._acquireMutex(lock.getAddress());
    if (this._userOpsWaiting > 0 || lock.isConnected() ||
      (lock._lastOperationLogFetch && Date.now() - lock._lastOperationLogFetch < OPLOG_COOLDOWN_MS)) {
      release();
      if (this._userOpsWaiting > 0 && !lock._newEventsResetTimer) {
        lock._newEventsResetTimer = setTimeout(() => {
          lock._newEventsResetTimer = null;
          lock.newEvents = false;
        }, 15000);
      }
      return;
    }
    let weConnected = false;
    try {
      let timedOut = false;
      const result = await withTimeout(lock.connect(true), 25000, 'newEventsConnect ' + lock.getAddress()).catch(async (e) => {
        timedOut = true;
        console.warn('_onLockUpdated connect timed out:', e.message);
        await this._abandonConnect(lock);
        return false;
      });
      if (!result) {
        if (!timedOut) {
          console.warn(`_onLockUpdated: connect(true) a échoué pour ${lock.getAddress()} (pas de connexion BLE établie)`);
        }
        this._resetGatewayConnectState(lock);
        this._scheduleNewEventsBackoff(lock);
        return;
      }
      weConnected = true;
      if (!lock.isConnected()) {
        console.warn('Lock disconnected immediately after connect(true)', lock.getAddress(), '— backoff');
        this._scheduleNewEventsBackoff(lock);
        return;
      }
      const oplogOk = await this._processOperationLog(lock);
      this._applyNewEventsOutcome(lock, oplogOk);
    } catch (error) {
      console.error('_onLockUpdated connect/process error:', error.message);
      this._scheduleNewEventsBackoff(lock);
    } finally {
      if (lock.isConnected()) {
        await lock.disconnect().catch(() => {});
      }
      release();
      if (!this.scanning && this._bleMutex.size === 0 && this.waitingForConnect.size === 0) {
        this.client.startMonitor();
      }
    }
  }

  /**
   * Met à jour les compteurs du cycle newEvents après une lecture automatique du journal :
   * remise à zéro du back-off d'échec en cas de succès, comptage des lectures vides
   * (cooldown progressif au-delà de EMPTY_MAX), back-off d'échec sinon.
   * @param {import('ttlock-sdk-js').TTLock} lock
   * @param {boolean} oplogOk résultat de _processOperationLog
   */
  _applyNewEventsOutcome(lock, oplogOk) {
    if (!oplogOk) {
      this._scheduleNewEventsBackoff(lock);
      return;
    }
    lock._newEventsFailCount = 0;
    lock._newEventsCooldownUntil = 0;
    const EMPTY_MAX = 5;
    if (lock._lastOplogNewCount > 0) {
      lock._newEventsEmptyCount = 0;
    } else {
      lock._newEventsEmptyCount = (lock._newEventsEmptyCount || 0) + 1;
      if (lock._newEventsEmptyCount >= EMPTY_MAX) {
        this._openNewEventsCooldown(
          lock,
          lock._newEventsEmptyCount - EMPTY_MAX + 1,
          `${lock._newEventsEmptyCount} lectures sans nouvelle opération`
        );
      }
    }
  }

  /**
   * Indique si la vérification d'état peut lire le journal sur sa propre connexion.
   * La connexion est déjà établie : le délai `oplog_cooldown` (qui espace les connexions)
   * ne s'applique pas. On respecte en revanche la fenêtre de back-off (échecs ou lectures
   * vides répétées) et on cède la place à une commande utilisateur en attente.
   * @param {import('ttlock-sdk-js').TTLock} lock
   * @returns {boolean}
   */
  _shouldReadOplogOnStatusCheck(lock) {
    if (typeof lock.hasNewEvents !== 'function' || !lock.hasNewEvents()) return false;
    if (lock._processingOperationLog || lock._manualOplogRunning) return false;
    if (this._userOpsWaiting > 0) return false;
    if (lock._newEventsCooldownUntil && Date.now() < lock._newEventsCooldownUntil) return false;
    return true;
  }

  /**
   * Contournement pour le SDK ≤ 0.8.1 en mode gateway : NobleWebsocketBinding n'implémente
   * pas cancelConnect(). Quand un connect n'obtient pas de réponse de l'ESP32 dans les 10 s,
   * NobleDevice appelle peripheral.cancelConnect() → noble appelle bindings.cancelConnect()
   * → TypeError avalé, et le drapeau `connecting` de la liaison reste à true. Tous les
   * connect() suivants sont alors ignorés par la liaison (rien n'est envoyé au gateway) et
   * échouent en silence au bout de 10 s — des heures d'« échec #N » jusqu'à ce que l'ESP32
   * émette de lui-même un connect/disconnect pour cette serrure.
   * On remet l'état de la liaison à zéro et on demande au gateway d'abandonner la tentative.
   * Sans effet dès que le SDK fournit cancelConnect().
   * @param {import('ttlock-sdk-js').TTLock} lock
   * @returns {boolean} true si un état bloqué a été débloqué
   */
  _resetGatewayConnectState(lock) {
    if (this.gateway !== 'noble') return false;
    const bindings = this.client?.bleService?.scanner?.noble?._bindings;
    if (!bindings || typeof bindings.cancelConnect === 'function') return false;
    const uuid = lock?.device?.device?.peripheral?.id;
    const peripheral = uuid ? bindings.peripherals?.get(uuid) : undefined;
    if (!peripheral || peripheral.connected || (!peripheral.connecting && !peripheral.bufferedConnect)) {
      return false;
    }
    peripheral.connecting = false;
    peripheral.bufferedConnect = false;
    try {
      bindings.disconnect(uuid);
    } catch (error) {
    }
    console.warn(`[Gateway] État de connexion bloqué réinitialisé pour ${lock.getAddress()} (cancelConnect absent du SDK)`);
    return true;
  }

  /**
   * Exponential back-off circuit breaker for the newEvents branch.
   *
   * Resetting lock.newEvents=false right after a failed connect(true)/admin-login
   * makes the SDK re-emit on the very next advertisement → a reconnect storm every
   * ~3 s (drains the lock battery, floods the log) when the lock never answers
   * checkAdmin or the BLE link is flaky. Instead, grow a per-lock cooldown window:
   * 15 s, 30 s, 60 s, 120 s … capped at 3 min. lock.newEvents stays true during the
   * window (no false→true transition → SDK stays quiet); a deferred timer flips it
   * back so exactly one retry fires after the back-off. A successful oplog fetch
   * resets the counter (see _handleNewEventsUpdate), so recovery is automatic.
   * @param {import('ttlock-sdk-js').TTLock} lock
   */
  _scheduleNewEventsBackoff(lock) {
    lock._newEventsFailCount = (lock._newEventsFailCount || 0) + 1;
    this._openNewEventsCooldown(lock, lock._newEventsFailCount, `échec #${lock._newEventsFailCount}`);
  }

  /**
   * Ouvre la fenêtre de cooldown newEvents, avec back-off exponentiel indexé sur `attempt`.
   * Partagé par le circuit-breaker d'échec (_scheduleNewEventsBackoff) et par la protection
   * contre les lectures vides répétées (_handleNewEventsUpdate) : dans les deux cas il faut
   * espacer les reconnexions sans jamais mettre lock.newEvents à false immédiatement.
   * @param {import('ttlock-sdk-js').TTLock} lock
   * @param {number} attempt rang de la tentative (1 = premier back-off)
   * @param {string} reason libellé affiché dans le log
   */
  _openNewEventsCooldown(lock, attempt, reason) {
    const BASE_MS = 15 * 1000;
    const MAX_MS = 3 * 60 * 1000;
    const backoff = Math.min(BASE_MS * 2 ** (Math.max(attempt, 1) - 1), MAX_MS);
    lock._newEventsCooldownUntil = Date.now() + backoff;
    console.warn(
      `newEvents: ${reason} pour ${lock.getAddress()} — ` +
      `prochaine tentative dans ${Math.round(backoff / 1000)} s`
    );
    if (lock._newEventsResetTimer) {
      clearTimeout(lock._newEventsResetTimer);
    }
    lock._newEventsResetTimer = setTimeout(() => {
      lock._newEventsResetTimer = null;
      lock.newEvents = false;
    }, backoff);
  }

  /**
   * Handle the lockedStatus branch of _onLockUpdated.
   * Emits lockStateUpdated (état seul, sans last_operation) basé sur le statut
   * mis à jour par le SDK depuis l'advertisement BLE.
   *
   * On utilise un événement dédié `lockStateUpdated` (et non `lockLock`/`lockUnlock`) pour
   * éviter de publier des données `last_operation` périmées : le journal opérationnel n'a
   * pas encore été lu à cet instant (la connexion BLE est en cours dans _handleNewEventsUpdate).
   * Les événements `lockLock`/`lockUnlock` restent émis depuis _processOperationLog, après
   * lecture complète du log, ce qui déclenche la publication de last_operation/last_access.
   * @param {import('ttlock-sdk-js').TTLock} lock
   */
  async _handleLockedStatusUpdate(lock) {
    const status = await lock.getLockStatus();
    if (status == LockedStatus.LOCKED || status == LockedStatus.UNLOCKED) {
      this.emit('lockStateUpdated', lock);
    }
  }

  /**
   * Vérification rapide et découplée de l'état verrouillé/déverrouillé, pour le cas où
   * le bit `isUnlock` de l'advertisement retombe (ex. verrouillage déclenché par le
   * capteur de porte) : le SDK ne peut alors pas fiabiliser lockedStatus depuis le cache
   * (voir TTLockApi.updateFromTTDevice) et positionne `statusUnverified=true` sans
   * émettre paramsChanged.lockedStatus. Seule une connexion BLE active confirme l'état
   * réel (onConnected appelle searchBycicleStatusCommand quand statusUnverified est vrai).
   *
   * Ce chemin est découplé de _handleNewEventsUpdate/oplog_cooldown : il a son propre
   * cooldown plus court (`status_check_cooldown`, défaut 10 s) que celui de l'oplog
   * complet (`oplog_cooldown`, défaut 60 s). Si la serrure signale de nouveaux événements,
   * le journal est lu sur cette même connexion (voir _shouldReadOplogOnStatusCheck) : le
   * détail de l'opération (last_operation/last_access) arrive avec la confirmation d'état
   * au lieu d'attendre la fin de `oplog_cooldown`, sans connexion BLE supplémentaire.
   * @param {import('ttlock-sdk-js').TTLock} lock
   */
  async _handleStatusUnverified(lock) {
    if (!lock.statusUnverified) return;
    if (lock._statusCheckInFlight) return;
    const STATUS_CHECK_COOLDOWN_MS = envInt('STATUS_CHECK_COOLDOWN', 10, 2) * 1000;
    if (lock._lastStatusCheckFetch && Date.now() - lock._lastStatusCheckFetch < STATUS_CHECK_COOLDOWN_MS) {
      return;
    }
    if (lock.isConnected() || lock._processingOperationLog || this.waitingForConnect.has(lock.getAddress())) {
      return;
    }
    const failCount = lock._statusCheckFailCount || 0;
    if (failCount > 0 && lock._lastStatusCheckFetch) {
      const backoff = Math.min(15000 * 2 ** (failCount - 1), 5 * 60 * 1000);
      if (Date.now() - lock._lastStatusCheckFetch < backoff) return;
    }
    lock._statusCheckInFlight = true;
    const release = await this._acquireMutex(lock.getAddress());
    let weConnected = false;
    try {
      if (!lock.statusUnverified) return;
      if (this._userOpsWaiting > 0 || lock.isConnected()) return;
      lock._lastStatusCheckFetch = Date.now();
      const result = await withTimeout(lock.connect(true), 25000, 'statusCheckConnect ' + lock.getAddress()).catch(async (e) => {
        console.warn('_handleStatusUnverified connect timed out:', e.message);
        await this._abandonConnect(lock);
        return false;
      });
      if (!result || !lock.isConnected()) {
        this._resetGatewayConnectState(lock);
        lock._statusCheckFailCount = failCount + 1;
        return;
      }
      lock._statusCheckFailCount = 0;
      weConnected = true;
      let statusRead = false;
      if (this._shouldReadOplogOnStatusCheck(lock)) {
        const oplogOk = await this._processOperationLog(lock);
        this._applyNewEventsOutcome(lock, oplogOk);
        statusRead = oplogOk && !lock.statusUnverified;
      }
      if (!statusRead && lock.isConnected()) {
        await lock.getLockStatus(true);
      }
      this.emit('lockStateUpdated', lock);
    } catch (error) {
      console.error('_handleStatusUnverified error:', error.message);
    } finally {
      lock._statusCheckInFlight = false;
      if (lock.isConnected()) {
        await lock.disconnect().catch(() => {});
      }
      release();
      if (weConnected && !this.scanning && this._bleMutex.size === 0 && this.waitingForConnect.size === 0) {
        this.client.startMonitor();
      }
    }
  }

  /**
   *
   * @param {import('ttlock-sdk-js').TTLock} lock
   */
  async _onLockUpdated(lock, paramsChanged) {
    console.log('lockUpdated', paramsChanged);
    if (paramsChanged.lockedStatus === true) {
      this._handleLockedStatusUpdate(lock).catch((e) =>
        console.error('_handleLockedStatusUpdate error:', e.message)
      );
    }
    if (paramsChanged.batteryCapacity === true) {
      this.emit('lockUpdated', lock);
      this.emit('lockBatteryUpdated', lock);
    }
    if (paramsChanged.newEvents === true && lock.hasNewEvents()) {
      await this._handleNewEventsUpdate(lock);
    }
  }

  async _processOperationLog(lock) {
    if (lock._processingOperationLog) return false;
    lock._processingOperationLog = true;
    lock._oplogAbandoned = false;
    try {
      if (!lock.isConnected()) return false;
      lock.adminAuth = false;
      let liveStatus = LockedStatus.UNKNOWN;
      try {
        liveStatus = await lock.getLockStatus(true);
      } catch (error) {
        console.warn(
          `_processOperationLog [${lock.getAddress()}]: lecture live de l'état échouée, repli sur le journal:`,
          error.message
        );
      }
      const OPLOG_READ_TIMEOUT_MS = 45 * 1000;
      let timeoutHandle;
      const readPromise = readOperationLogIncremental(lock);
      const timeoutPromise = new Promise((_, reject) => {
        timeoutHandle = setTimeout(async () => {
          console.warn(`_processOperationLog [${lock.getAddress()}]: lecture oplog trop longue (budget ${OPLOG_READ_TIMEOUT_MS / 1000}s dépassé) — déconnexion forcée`);
          lock._oplogAbandoned = true;
          if (lock.isConnected()) await lock.disconnect().catch(() => {});
          await sleep(1000);
          reject(new Error('BLE timeout (_processOperationLog oplog read)'));
        }, OPLOG_READ_TIMEOUT_MS);
      });
      let readResult;
      try {
        readResult = await Promise.race([readPromise, timeoutPromise]);
      } finally {
        clearTimeout(timeoutHandle);
      }
      const operations = Array.isArray(readResult.operations) ? readResult.operations : [];
      if (lock._lastProcessedRecordNumber === undefined) {
        lock._lastProcessedRecordNumber = store.getLastProcessedRecord(lock.getAddress());
      }
      if (lock._lastProcessedDate === undefined) {
        lock._lastProcessedDate = store.getLastProcessedDate(lock.getAddress());
      }
      const head = readResult.head;
      const { newOps, lastRecord, lastDate, resynced } = selectNewOperations(operations, head, {
        lastRecord: lock._lastProcessedRecordNumber,
        lastDate: lock._lastProcessedDate
      });
      if (resynced && head && head.recordNumber < lock._lastProcessedRecordNumber) {
        console.warn(`_processOperationLog [${lock.getAddress()}]: tête d'écriture #${head.recordNumber} < seuil ${lock._lastProcessedRecordNumber} — journal circulaire (ou reset serrure), réalignement du seuil`);
      }
      if (!readResult.adminOk && newOps.length === 0) {
        console.warn(`_processOperationLog [${lock.getAddress()}]: adminAuth absent — authentification admin BLE échouée ou déconnexion pendant la lecture`);
        lock._lastOperationLogFetch = Date.now();
        return false;
      }
      lock.newEvents = false;
      lock._lastOperationLogFetch = Date.now();
      lock._lastOplogNewCount = newOps.length;
      const totalOps = operations.length;
      lock._lastProcessedRecordNumber = lastRecord;
      lock._lastProcessedDate = lastDate;
      store.setLastProcessedRecord(lock.getAddress(), lastRecord);
      store.setLastProcessedDate(lock.getAddress(), lastDate);
      const headLabel = head ? `#${head.recordNumber}@${head.operateDate}` : 'aucune';
      if (newOps.length > 0) {
        const newSummary = newOps
          .slice(0, 10)
          .map(op => `#${op.recordNumber} type=${op.recordType}`)
          .join(', ') + (newOps.length > 10 ? ', …' : '');
        console.log('_processOperationLog: succès pour', lock.getAddress(),
          `(journal ${totalOps} op(s), tête ${headLabel}, ${newOps.length} nouvelle(s): ${newSummary})`);
      } else {
        console.log('_processOperationLog: succès pour', lock.getAddress(),
          `(journal ${totalOps} op(s), tête ${headLabel}, aucune nouvelle)`);
      }
      const chronological = [...newOps].sort(
        (a, b) => (a.operateDate || 0) - (b.operateDate || 0) || a.recordNumber - b.recordNumber
      );
      if (resynced && newOps.length > 0) {
        console.log('_processOperationLog: resynchronisation pour', lock.getAddress(),
          `— ${newOps.length} opération(s) rattrapée(s), événements non émis`);
      } else {
        for (const op of chronological) {
          this.emit('lockOperation', lock, this._enrichOperation(structuredClone(op)));
        }
      }
      if (newOps.length > 0) this.emit('operationLogUpdated', lock);
      let lastStatus = LockedStatus.UNKNOWN;
      for (let op of chronological) {
        const category = resolveCategory(op.recordType, this._sdkCategory(op.recordType));
        if (category === 'UNLOCK') {
          lastStatus = LockedStatus.UNLOCKED;
        } else if (category === 'LOCK') {
          lastStatus = LockedStatus.LOCKED;
        }
      }
      const finalStatus = liveStatus != LockedStatus.UNKNOWN ? liveStatus : lastStatus;
      if (finalStatus === LockedStatus.UNLOCKED) this.emit('lockUnlock', lock);
      else if (finalStatus === LockedStatus.LOCKED) this.emit('lockLock', lock);
      return true;
    } catch (error) {
      console.error('_processOperationLog error:', error.message);
      lock._oplogAbandoned = true;
      lock.newEvents = false;
      lock._lastOperationLogFetch = Date.now();
      return false;
    } finally {
      lock._processingOperationLog = false;
    }
  }

  /** Stop scan after 30 seconds */
  async _scanTimer() {
    if (this.scanTimer === undefined) {
      this.scanTimer = setTimeout(() => {
        this.stopScan();
      }, 30 * 1000);
    }
  }
}

const manager = new Manager();

export { withSessionTimeout };
export default manager;
