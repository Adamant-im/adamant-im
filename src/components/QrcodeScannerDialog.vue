<template>
  <v-dialog v-model="show" :class="classes.root" width="var(--a-secondary-dialog-width)">
    <v-card :class="classes.root">
      <!-- Camera Waiting -->
      <v-row
        v-if="cameraStatus === 'waiting'"
        justify="center"
        align="center"
        :class="`${classes.root}__status`"
        gap="0"
      >
        <div :class="`${classes.root}__status-title`">
          {{ t('scan.waiting_camera') }}
        </div>
        <v-progress-circular
          indeterminate
          color="primary"
          :size="QRCODE_SCANNER_WAITING_SPINNER_SIZE"
          :class="`${classes.root}__waiting-spinner`"
        />
      </v-row>

      <!-- Camera Active -->
      <v-row v-show="cameraStatus === 'active'" gap="0">
        <v-col cols="12">
          <div :class="classes.camera">
            <video ref="videoElement" />
            <v-menu v-if="cameras.length > 1" offset-y :class="classes.cameraSelect">
              <template #activator="{ props }">
                <v-btn variant="text" color="white" v-bind="props">
                  <v-icon size="x-large" :icon="mdiCamera" />
                </v-btn>
              </template>
              <v-list>
                <v-list-item
                  v-for="(camera, index) in cameras"
                  :key="index"
                  @click="currentCamera = index"
                  :disabled="currentCamera === index"
                >
                  <v-list-item-title>{{ camera.label }}</v-list-item-title>
                </v-list-item>
              </v-list>
            </v-menu>
          </div>
        </v-col>
        <v-col cols="12" :class="`${classes.root}__hint`">
          <h3 :class="`${classes.root}__hint-title`">
            {{ t('scan.hold_your_device') }}
          </h3>
        </v-col>
      </v-row>

      <!-- No Camera || No access || No stream -->
      <v-row
        v-if="
          cameraStatus === 'nocamera' || cameraStatus === 'noaccess' || cameraStatus === 'nostream'
        "
        justify="center"
        align="center"
        :class="`${classes.root}__state`"
        gap="0"
      >
        <v-col cols="12">
          <template v-if="cameraStatus === 'nocamera'">
            <h3 :class="`${classes.root}__state-title`">
              {{ t('scan.no_camera_found') }}
            </h3>
            <p :class="`${classes.root}__state-message`">
              {{ t('scan.connect_camera') }}
            </p>
          </template>
          <template v-else-if="cameraStatus === 'noaccess'">
            <h3 :class="`${classes.root}__state-title`">
              {{ t('scan.no_camera_access') }}
            </h3>
            <p :class="`${classes.root}__state-message`">
              {{ t('scan.grant_camera_permissions') }}
            </p>
          </template>
          <template v-else-if="cameraStatus === 'nostream'">
            <h3 :class="`${classes.root}__state-title`">
              {{ t('scan.no_camera_stream') }}
            </h3>
            <safe-html
              tag="p"
              :class="`${classes.root}__state-message`"
              :html="noStreamDetailsMessage"
              profile="ui"
            />
          </template>
        </v-col>
      </v-row>

      <v-divider class="a-divider" />

      <v-card-actions :class="`${classes.root}__dialog-actions`">
        <v-spacer />
        <v-btn variant="text" class="a-btn-regular" @click="show = false">
          {{ t('scan.close_button') }}
        </v-btn>
      </v-card-actions>
    </v-card>
  </v-dialog>
</template>

<script lang="ts">
import { computed, defineComponent, onMounted, onBeforeUnmount, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useStore } from 'vuex'

import { Scanner } from '@/lib/zxing'
import SafeHtml from '@/components/common/SafeHtml'
import { escapeHtml } from '@/lib/markdown'
import { mdiCamera } from '@mdi/js'
import { logger } from '@/utils/devTools/logger'
import { QRCODE_SCANNER_WAITING_SPINNER_SIZE } from '@/components/Qrcode/helpers/uiMetrics'

const className = 'qrcode-scanner-dialog'
const classes = {
  root: className,
  camera: `${className}__camera`,
  cameraSelect: `${className}__camera-select`
}

type CameraStatus = 'waiting' | 'active' | 'nocamera' | 'noaccess' | 'nostream'

export default defineComponent({
  components: {
    SafeHtml
  },
  props: {
    modelValue: {
      type: Boolean,
      required: true
    }
  },
  emits: ['scan', 'update:modelValue'],
  setup(props, { emit }) {
    const store = useStore()
    const { t } = useI18n()

    const videoElement = ref<HTMLVideoElement | null>(null)
    const cameraStatus = ref<CameraStatus>('waiting')
    let scanner: Scanner | null = null
    const cameras = ref<MediaDeviceInfo[]>([])
    const currentCamera = ref<number | null>(null)
    const noStreamDetails = ref<string | null>(null)
    let isUnmounted = false
    let isScanned = false

    const show = computed<boolean>({
      get() {
        return props.modelValue
      },
      set(value) {
        emit('update:modelValue', value)
      }
    })

    // The message carries markup from the locale file, so the interpolated browser error
    // text has to be escaped before it is placed into it.
    const noStreamDetailsMessage = computed(() =>
      t('scan.no_stream_details', {
        noStreamDetails: escapeHtml(noStreamDetails.value ?? '')
      })
    )

    const init = async () => {
      try {
        scanner = new Scanner({
          videoElement: videoElement.value!
        })

        await scanner.init()
        const foundCameras = await scanner.getCameras()
        if (!isUnmounted) cameras.value = foundCameras
      } catch (error) {
        if (isUnmounted) return
        cameraStatus.value = 'nocamera'
        onError(error as Error)
      }
    }

    const onScan = (content: string) => {
      // The same code may be decoded again before the camera is off
      if (isScanned) return

      isScanned = true
      scanner?.stop()
      emit('scan', content)
      show.value = false
    }

    const onError = (error: Error) => {
      store.dispatch('snackbar/show', {
        message: t('scan.something_wrong')
      })
      logger.log('qrcode-scanner-dialog', 'warn', error)
    }

    watch(cameras, (cameras) => {
      if (cameras.length > 0) {
        currentCamera.value = cameras.length >= 2 ? 1 : 0

        cameraStatus.value = 'active'
      } else {
        cameraStatus.value = 'nocamera'
      }
    })

    watch(currentCamera, () => {
      // Until the user allows the camera, the browser does not tell which of them is the back one
      const useFrontCamera = cameras.value.length > 1 && currentCamera.value === 0

      void scanner?.start(
        useFrontCamera,
        (result) => {
          if (result) onScan(result.getText()) // text is private field for zxing/browser
        },
        (error) => {
          if (error.name === 'NotAllowedError') {
            cameraStatus.value = 'noaccess'
          } else {
            cameraStatus.value = 'nostream'
            noStreamDetails.value = `${error.name} ${error.message}`
          }

          onError(error)
        }
      )
    })

    onMounted(() => {
      init()
    })

    onBeforeUnmount(() => {
      isUnmounted = true
      scanner?.stop()
    })

    return {
      t,
      cameras,
      cameraStatus,
      classes,
      currentCamera,
      noStreamDetails,
      noStreamDetailsMessage,
      props,
      QRCODE_SCANNER_WAITING_SPINNER_SIZE,
      show,
      videoElement,
      mdiCamera
    }
  }
})
</script>

<style lang="scss" scoped>
@use '@/assets/styles/components/_secondary-dialog.scss' as secondaryDialog;
@use '@/assets/styles/themes/adamant/_mixins.scss' as mixins;

.qrcode-scanner-dialog {
  @include secondaryDialog.a-secondary-dialog-card-frame();

  &__status,
  &__state {
    padding: var(--a-space-8) var(--a-space-6);
  }

  &__waiting-spinner {
    margin-inline-start: var(--a-space-4);
  }

  &__hint {
    padding: var(--a-space-6);
  }

  &__hint-title,
  &__state {
    text-align: center;
  }

  &__hint-title {
    @include mixins.a-text-regular();
  }

  &__status-title,
  &__state-title {
    @include mixins.a-text-header();
    margin: 0;
  }

  &__state-message {
    @include mixins.a-text-regular();
    margin-top: var(--a-space-1);
    margin-bottom: 0;
  }

  &__camera {
    width: 100%;
    height: var(--a-qrcode-scanner-camera-height);
    background-color: var(--a-color-surface-camera);
    position: relative;

    video {
      width: inherit;
      height: inherit;
      position: absolute;
      left: 0;
      top: 0;
    }
  }

  &__camera-select {
    position: absolute;
    inset-inline-end: 0;
    bottom: 0;
    :deep(.v-btn) {
      min-width: auto;
      padding: 0 var(--a-qrcode-scanner-camera-select-padding-inline);
    }
  }
}
</style>
