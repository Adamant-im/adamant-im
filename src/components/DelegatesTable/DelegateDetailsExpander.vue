<template>
  <v-card flat :class="classes.root">
    <v-list :class="classes.list" density="compact">
      <v-list-item :class="classes.listItem">
        <v-list-item-title :class="classes.address">
          <a
            :href="useGuardedTorLink ? undefined : delegateExplorerUrl"
            :target="useGuardedTorLink ? undefined : '_blank'"
            :rel="useGuardedTorLink ? undefined : 'noopener noreferrer'"
            :role="useGuardedTorLink ? 'link' : undefined"
            :tabindex="useGuardedTorLink ? '0' : undefined"
            :data-external-href="useGuardedTorLink ? delegateExplorerUrl : undefined"
            @click="guardExternalLink"
            @auxclick="guardExternalLink"
            @keydown="guardExternalLink"
          >
            {{ delegate.address }}
          </a>
        </v-list-item-title>
      </v-list-item>

      <v-list-item v-for="(item, i) in delegateDetails" :key="i" :class="classes.listItem">
        <template #prepend>
          <v-list-item-title :class="classes.label">
            {{ item.title }}
          </v-list-item-title>
        </template>

        <template #append>
          <v-list-item-title :class="[classes.label, classes.value]">
            {{ item.value }}
          </v-list-item-title>
        </template>
      </v-list-item>
    </v-list>
  </v-card>
</template>

<script>
import { computed, defineComponent, toRefs } from 'vue'
import { useI18n } from 'vue-i18n'

import { getExplorerDelegateUrl } from '@/config/utils'
import numberFormat from '@/filters/numberFormat'
import { guardExternalLink, requiresTorClearnetConfirmation } from '@/lib/openExternalLink'

export default defineComponent({
  props: {
    delegate: {
      type: Object,
      required: true
    }
  },
  setup(props) {
    const { delegate } = toRefs(props)
    const className = 'delegate-details-expander'
    const classes = {
      root: className,
      list: `${className}__list`,
      listItem: `${className}__list-item`,
      address: `${className}__address`,
      label: `${className}__label`,
      value: `${className}__value`
    }

    const { t } = useI18n()
    const delegateExplorerUrl = computed(() => getExplorerDelegateUrl(delegate.value.address))
    const useGuardedTorLink = computed(() =>
      requiresTorClearnetConfirmation(delegateExplorerUrl.value)
    )

    const delegateDetails = computed(() => [
      {
        title: t('votes.delegate_uptime'),
        value: `${delegate.value.productivity}%`
      },
      {
        title: t('votes.delegate_forged'),
        value: `${numberFormat(delegate.value.forged / 1e8, 1)} ADM`
      },
      {
        title: t('votes.delegate_link'),
        value: delegate.value.link
      },
      {
        title: t('votes.delegate_description'),
        value: delegate.value.description
      }
    ])

    return {
      classes,
      delegateDetails,
      delegateExplorerUrl,
      useGuardedTorLink,
      getExplorerDelegateUrl,
      guardExternalLink
    }
  }
})
</script>

<style lang="scss">
@use 'sass:map';
@use '@/assets/styles/settings/_colors.scss';
@use '@/assets/styles/themes/adamant/_mixins.scss';
@use 'vuetify/settings';

.delegate-details-expander {
  margin-block: var(--a-delegate-details-expander-margin-block);
  margin-inline: var(--a-delegate-details-expander-margin-inline);

  &__list-item {
    min-height: var(--a-delegate-details-expander-item-height);
    padding-inline: var(--a-delegate-details-expander-item-padding-inline);
  }
  &__address {
    a {
      @include mixins.a-text-active();
      cursor: pointer;
    }
  }

  &__label {
    @include mixins.a-text-explanation();
  }

  &__value {
    text-align: end;
  }
}

.v-theme--light {
  .delegate-details-expander {
    background-color: map.get(colors.$adm-colors, 'secondary2');

    &__address {
      a {
        color: map.get(colors.$adm-colors, 'regular');
      }
    }

    &__list {
      background-color: transparent;
    }
  }
}

.v-theme--dark {
  .delegate-details-expander {
    background-color: map.get(colors.$adm-colors, 'secondary2');

    &__address {
      a {
        color: map.get(colors.$adm-colors, 'primary');
      }
    }
  }
}
</style>
