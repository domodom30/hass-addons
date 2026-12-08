import { createRouter, createWebHashHistory } from 'vue-router'
import Home from '../views/Home.vue'
import Activity from '../views/Activity.vue'

const routes = [
  {
    path: '/',
    name: 'Home',
    component: Home
  },
  {
    path: '/activity/:address?',
    name: 'Activity',
    component: Activity
  },
  {
    path: '/:pathMatch(.*)*',
    redirect: '/'
  }
]

const router = createRouter({
  history: createWebHashHistory(),
  routes
})

export default router
