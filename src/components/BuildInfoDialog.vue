<template>
  <v-dialog v-model="show" eager width="var(--a-secondary-dialog-width)" :class="className">
    <v-card>
      <v-card-title :class="`${className}__card-title`">
        {{ t('build_info.dialog_title') }}
      </v-card-title>

      <v-divider class="a-divider" />

      <v-card-text :class="`${className}__body`">
        <div :class="`${className}__about`">
          {{ t('build_info.about_text') }}
          <a :class="`${className}__link`" href="#" @click.prevent="openRepoLink">
            {{ GITHUB_REPO_URL }}</a>.
        </div>

        <div :class="`${className}__section-title`">
          {{ t('build_info.info_title') }}
        </div>

        <div :class="`${className}__meta`">
          <div
            :class="[
              `${className}__meta-row`,
              { [`${className}__meta-row--clickable`]: canUnlockDevMode }
            ]"
            data-test-id="dialog-version-row"
            @click="onVersionRowClick"
          >
            {{ t('build_info.version') }}:
            <span :class="`${className}__value`">v{{ info.version }}</span>
          </div>
          <div v-if="info.isTestnet" :class="`${className}__meta-row`">
            {{ t('build_info.network') }}:
            <span :class="`${className}__testnet-badge`">{{ t('build_info.testnet') }}</span>
          </div>
          <div :class="`${className}__meta-row`">
            {{ t('build_info.branch') }}:
            <a
              v-if="info.branch"
              :class="[`${className}__link`, `${className}__value`]"
              href="#"
              @click.prevent="openBranchLink"
            >
              {{ info.branch }}
            </a>
            <span v-else :class="`${className}__value`">—</span>
          </div>
          <div v-if="info.prNumber" :class="`${className}__meta-row`">
            {{ t('build_info.pull_request') }}:
            <a
              :class="[`${className}__link`, `${className}__value`]"
              href="#"
              @click.prevent="openPrLink"
            >
              #{{ info.prNumber }}
            </a>
          </div>
          <div :class="`${className}__meta-row`">
            {{ t('build_info.commit') }}:
            <a
              v-if="info.commit"
              :class="[`${className}__link`, `${className}__value`]"
              href="#"
              @click.prevent="openCommitLink"
            >
              {{ info.commit }}
            </a>
            <span v-else :class="`${className}__value`">—</span>
          </div>
          <div :class="`${className}__meta-row`">
            {{ t('build_info.author') }}:
            <a
              v-if="info.author"
              :class="[`${className}__link`, `${className}__value`]"
              href="#"
              @click.prevent="openAuthorLink"
            >
              {{ info.author }}
            </a>
            <span v-else :class="`${className}__value`">—</span>
          </div>
          <div :class="`${className}__meta-row`">
            {{ t('build_info.build_date') }}:
            <span :class="`${className}__value`">{{ info.buildDate }}</span>
          </div>
        </div>

        <div v-if="confirmingReload" :class="`${className}__confirm-warning`">
          {{ t('build_info.confirm_reload_logged_in') }}
        </div>
      </v-card-text>

      <v-card-actions :class="`${className}__actions`">
        <v-spacer />

        <template v-if="confirmingReload">
          <v-btn
            variant="text"
            class="a-btn-regular"
            :disabled="isUpdating"
            @click="confirmingReload = false"
          >
            {{ t('build_info.cancel') }}
          </v-btn>

          <v-btn variant="text" class="a-btn-regular" :disabled="isUpdating" @click="executeReload">
            <v-progress-circular
              v-show="isUpdating"
              indeterminate
              color="primary"
              :size="AUTH_FORM_SUBMIT_SPINNER_SIZE"
              :class="`${className}__submit-spinner`"
            />
            {{ isUpdating ? t('build_info.updating') : t('build_info.update_button') }}
          </v-btn>
        </template>

        <template v-else>
          <v-btn variant="text" class="a-btn-regular" @click="show = false">
            {{ t('build_info.close') }}
          </v-btn>

          <v-btn
            v-if="canForceRefresh"
            variant="text"
            class="a-btn-regular"
            :disabled="isUpdating"
            @click="handleUpdateClick"
          >
            <v-progress-circular
              v-show="isUpdating"
              indeterminate
              color="primary"
              :size="AUTH_FORM_SUBMIT_SPINNER_SIZE"
              :class="`${className}__submit-spinner`"
            />
            {{ isUpdating ? t('build_info.updating') : t('build_info.update_button') }}
          </v-btn>
        </template>
      </v-card-actions>
    </v-card>
  </v-dialog>
</template>

<script setup lang="ts">
import { computed, ref, type PropType } from 'vue'
import { useStore } from 'vuex'
import { useI18n } from 'vue-i18n'
import { Capacitor } from '@capacitor/core'
import { openExternalLink } from '@/lib/openExternalLink'
import { AUTH_FORM_SUBMIT_SPINNER_SIZE } from '@/components/Login/helpers/uiMetrics'
import {
  buildInfo as defaultBuildInfo,
  GITHUB_REPO_URL,
  getBranchUrl,
  getCommitUrl,
  getAuthorUrl,
  getPrUrl,
  forceAppUpdate,
  type BuildMetadata
} from '@/lib/buildInfo'

const props = defineProps({
  modelValue: {
    type: Boolean,
    required: true
  },
  buildInfo: {
    type: Object as PropType<BuildMetadata>,
    default: () => defaultBuildInfo
  },
  allowDevModeUnlock: {
    type: Boolean,
    default: false
  }
})

const emit = defineEmits(['update:modelValue'])

const store = useStore()
const { t } = useI18n()
const className = 'build-info-dialog'
const isUpdating = ref(false)
const confirmingReload = ref(false)
const dialogTapCount = ref(0)

const show = computed({
  get: () => props.modelValue,
  set: (val: boolean) => {
    if (!val) {
      confirmingReload.value = false
    }
    emit('update:modelValue', val)
  }
})

const info = computed<BuildMetadata>(() => props.buildInfo || defaultBuildInfo)
const canUnlockDevMode = computed(() => import.meta.env.DEV && props.allowDevModeUnlock)

const canForceRefresh = computed(() => {
  if (typeof window !== 'undefined' && window.adamantDesktop?.isElectron) {
    return false
  }
  return !Capacitor.isNativePlatform()
})

const openRepoLink = () => {
  openExternalLink(GITHUB_REPO_URL)
}

const openBranchLink = () => {
  openExternalLink(getBranchUrl(info.value.branch))
}

const openCommitLink = () => {
  openExternalLink(getCommitUrl(info.value.commit))
}

const openAuthorLink = () => {
  openExternalLink(getAuthorUrl(info.value.author))
}

const openPrLink = () => {
  if (info.value.prNumber) {
    openExternalLink(getPrUrl(info.value.prNumber))
  }
}

const onVersionRowClick = () => {
  if (canUnlockDevMode.value) {
    dialogTapCount.value++
    if (dialogTapCount.value === 10 && store) {
      store.commit('options/updateOption', {
        key: 'devModeEnabled',
        value: true
      })
      store.dispatch('snackbar/show', {
        message: 'Dev screens enabled',
        timeout: 3000
      })
    }
  }
}

const handleUpdateClick = () => {
  if (store?.getters?.isLogged) {
    confirmingReload.value = true
    return
  }
  executeReload()
}

const executeReload = async () => {
  isUpdating.value = true
  try {
    const result = await forceAppUpdate()
    if (result === 'offline' && store) {
      store.dispatch('snackbar/show', {
        message: t('build_info.offline_message'),
        timeout: 3000
      })
    }
  } finally {
    isUpdating.value = false
  }
}
</script>

<style lang="scss" scoped>
@use 'sass:map';
@use '@/assets/styles/settings/_colors.scss';
@use '@/assets/styles/components/_secondary-dialog.scss' as secondaryDialog;
@use 'vuetify/settings';

.build-info-dialog {
  @include secondaryDialog.a-secondary-dialog-card-frame();

  &__card-title {
    @include secondaryDialog.a-secondary-dialog-title();
  }

  &__body {
    @include secondaryDialog.a-secondary-dialog-body-copy();
  }

  &__about {
    word-break: break-word;
  }

  &__section-title {
    word-break: break-word;
    margin-top: var(--a-space-4);
    margin-bottom: var(--a-space-3);
  }

  &__meta {
    display: flex;
    flex-direction: column;
  }

  &__meta-row {
    padding-block: 2px;
    word-break: break-word;

    &--clickable {
      cursor: pointer;
      user-select: none;
    }
  }

  &__confirm-warning {
    margin-top: var(--a-space-4);
    word-break: break-word;
  }

  &__value {
    font-family: inherit;
    font-weight: inherit;
  }

  &__link {
    @include secondaryDialog.a-secondary-dialog-link-action();
    font-size: inherit;
    font-weight: inherit;
    cursor: pointer;

    &:hover {
      opacity: var(--a-opacity-interactive-hover, 0.8);
    }
  }

  &__testnet-badge {
    font-weight: inherit;
    text-transform: uppercase;
  }

  &__submit-spinner {
    margin-inline-end: var(--a-auth-control-inline-gap);
  }
}

.v-theme--light {
  .build-info-dialog {
    &__card-title {
      color: map.get(colors.$adm-colors, 'regular');
    }

    &__confirm-warning {
      color: inherit;
      border-inline-start: 3px solid map.get(colors.$adm-colors, 'attention');
      padding-inline-start: var(--a-space-2);
    }

    &__testnet-badge {
      background: map.get(colors.$adm-colors, 'attention');
      color: rgba(0, 0, 0, 0.87);
      padding: 1px 6px;
      border-radius: var(--a-radius-xs, 4px);
    }
  }
}

.v-theme--dark {
  .build-info-dialog {
    &__card-title {
      color: map.get(settings.$shades, 'white');
    }

    &__confirm-warning {
      color: map.get(colors.$adm-colors, 'attention');
    }

    &__testnet-badge {
      color: map.get(colors.$adm-colors, 'attention');
    }
  }
}
</style>
