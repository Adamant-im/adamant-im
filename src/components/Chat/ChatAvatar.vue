<template>
  <div :class="classes" :style="avatarSizeStyles" @click="$attrs.onClick">
    <img v-if="image" :src="image" :width="size" :height="size" />
    <canvas ref="canvas" :width="canvasSize" :height="canvasSize" :class="`${className}__canvas`" />
  </div>
</template>

<script>
import { getPublicKey } from '@/lib/adamant-api'
import Identicon from '@/lib/identicon'

export default {
  inheritAttrs: false,
  props: {
    size: {
      type: Number,
      default: 40
    },
    userId: {
      type: String,
      required: true
    },
    usePublicKey: {
      type: Boolean,
      default: false
    }
  },
  data: () => ({
    /** Identicon of the address, shown until the public key is known */
    fallbackAvatar: null
  }),
  computed: {
    className: () => 'chat-avatar',
    isClickable() {
      return !!this.$attrs.onClick
    },
    classes() {
      return [this.className, { [`${this.className}--clickable`]: this.isClickable }]
    },
    avatarSizeStyles() {
      return {
        '--a-chat-avatar-size': `${this.size}px`
      }
    },
    image() {
      return this.$store.getters['identicon/avatar'](this.userId) || this.fallbackAvatar
    },
    canvasSize() {
      return this.size < 40 ? 40 : this.size
    },
    isAvatarCached() {
      return this.$store.getters['identicon/isAvatarCached'](this.userId)
    },
    publicKey() {
      return this.$store.getters.publicKey(this.userId)
    }
  },
  watch: {
    userId() {
      this.fallbackAvatar = null
      this.getAvatar()
    },
    // The key may be requested by another component, or later, if there was no connection
    publicKey() {
      this.getAvatar()
    }
  },
  mounted() {
    this.getAvatar()
  },
  methods: {
    /**
     * Creates the avatar and saves it to the store, if it is not there yet. An identicon of the
     * address is not saved: it differs from the one of the public key, and would replace it until
     * the app is restarted.
     */
    async getAvatar() {
      if (this.isAvatarCached) return
      if (!this.usePublicKey) {
        this.fallbackAvatar = this.drawIdenticon(this.userId)
        return
      }

      const { userId } = this
      try {
        const publicKey = await getPublicKey(userId)
        if (this.isAvatarCached || !this.$refs.canvas || userId !== this.userId) return

        this.$store.dispatch('identicon/saveAvatar', {
          userId,
          Base64: this.drawIdenticon(publicKey)
        })
      } catch {
        // The user has no public key yet, or there is no connection
        if (this.$refs.canvas && userId === this.userId) {
          this.fallbackAvatar = this.drawIdenticon(userId)
        }
      }
    },
    /**
     * Draws an identicon on the hidden canvas.
     * @param {string} seed public key or address
     * @returns {string} Base64 image data
     */
    drawIdenticon(seed) {
      const { canvas } = this.$refs
      new Identicon().avatar(canvas, seed, this.canvasSize)

      return canvas.toDataURL()
    }
  }
}
</script>

<style lang="scss" scoped>
.chat-avatar {
  width: var(--a-chat-avatar-size);
  height: var(--a-chat-avatar-size);
  line-height: 1;

  &__canvas {
    display: none;
  }

  &--clickable {
    cursor: pointer;
  }

  img {
    display: block;
  }
}
</style>
