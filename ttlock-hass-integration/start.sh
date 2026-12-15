#!/usr/bin/env bashio

export MQTT_HOST=$(bashio::services mqtt "host")
export MQTT_PORT=$(bashio::services mqtt "port")
export MQTT_SSL=$(bashio::services mqtt "ssl")
export MQTT_USER=$(bashio::services mqtt "username")
export MQTT_PASS=$(bashio::services mqtt "password")
export MQTT_DISCOVERY_PREFIX=$(bashio::config "discovery_prefix")
export LOCK_OFFLINE_TIMEOUT=$(bashio::config "lock_offline_timeout")
export MAX_OPLOG=$(bashio::config "max_oplog")
export OPLOG_COOLDOWN=$(bashio::config "oplog_cooldown")
export STATUS_CHECK_COOLDOWN=$(bashio::config "status_check_cooldown")
# Use Home Assistant's time zone: the lock records local time, so log timestamps get the
# (DST-correct) offset expected by HA device_class: timestamp sensors.
export TZ=$(bashio::info.timezone)
export GATEWAY=$(bashio::config "gateway")
export GATEWAY_HOST=$(bashio::config "gateway_host")
export GATEWAY_PORT=$(bashio::config "gateway_port")
export GATEWAY_KEY=$(bashio::config "gateway_key")
export GATEWAY_USER=$(bashio::config "gateway_user")
export GATEWAY_PASS=$(bashio::config "gateway_pass")
if $(bashio::config.true "ignore_crc"); then
  echo "IGNORE CRC TRUE"
  export TTLOCK_IGNORE_CRC=1
fi
if $(bashio::config.equals "gateway" "noble"); then
  echo "Disable noble auto-binding"
  export NOBLE_WEBSOCKET=1
fi
if $(bashio::config.true "debug_communication"); then
  echo "Debug communication ON"
  export TTLOCK_DEBUG_COMM=1
fi
if $(bashio::config.true "debug_mqtt"); then
  echo "Debug MQTT"
  export MQTT_DEBUG=1
fi
if $(bashio::config.true "gateway_debug"); then
  echo "Debug gateway"
  export WEBSOCKET_DEBUG=1
fi

cd /app
# exec: node replaces the shell and gets the Supervisor's SIGTERM directly
# (without exec, bash dies on the signal without forwarding it: exit 143, no clean stop).
exec node ./index.js