import '@/lib/configureZod'
import { createApp } from 'vue'
import { VueQueryPlugin } from '@tanstack/vue-query'
import { queryClient } from '@/plugins/vueQuery'

import App from './App.vue'
import { router } from './router'
import { pinia } from '@/plugins/pinia'
import store from './store/index.js'
import { i18n } from './i18n'
import { vuetify } from '@/plugins/vuetify'
import { registerGlobalComponents } from './plugins/layout'
import { longPressDirective } from '@/directives/longPress'
import '@/assets/styles/app.scss'

const app = createApp(App)

app.use(router)
app.use(store)
app.use(pinia)
app.use(i18n)
app.use(vuetify)
app.use(VueQueryPlugin, { queryClient })
app.directive('longpress', longPressDirective)

registerGlobalComponents(app)

app.mount('#app')

document.title = i18n.global.t('app_title')
