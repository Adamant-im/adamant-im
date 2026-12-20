import { describe, expect, it } from 'vitest'
import { shouldDisplayChat } from '@/components/Chat/helpers/chatVisibility'
import { ADELINA_AI_CHAT_ID, BOUNTY_BOT_CHAT_ID, WELCOME_CHAT_ID } from '@/lib/chat/meta/chat-meta'
import { isAdamantChat, isStaticChat, isVirtualChat } from '@/lib/chat/meta/utils'
import { createPartnersListState } from '@/store/modules/partners/utils/createPartnersListState'

describe('isAdamantChat', () => {
  it('should return `true` when it is Bounty Wallet', () => {
    expect(isAdamantChat('U15423595369615486571')).toBe(true)
  })

  it('should return `true` when is Exchange Bot', () => {
    expect(isAdamantChat('U5149447931090026688')).toBe(true)
  })

  it('should return `true` when is ADAMANT Welcome chat', () => {
    expect(isAdamantChat('chats.virtual.welcome_message_title')).toBe(true)
  })

  it('should return `false` when is not an ADAMANT chat', () => {
    expect(isAdamantChat('U123456')).toBe(false)
  })
})

describe('isStaticChat', () => {
  it('hides Adelina AI and Bounty Bot without history while keeping their display names', () => {
    expect(isAdamantChat(ADELINA_AI_CHAT_ID)).toBe(true)
    expect(isStaticChat(ADELINA_AI_CHAT_ID)).toBe(false)
    expect(isStaticChat(BOUNTY_BOT_CHAT_ID)).toBe(false)
    expect(isStaticChat(WELCOME_CHAT_ID)).toBe(true)

    expect(
      shouldDisplayChat({
        isAdamantChat: isAdamantChat(ADELINA_AI_CHAT_ID),
        isStaticChat: isStaticChat(ADELINA_AI_CHAT_ID),
        messagesCount: 1
      })
    ).toBe(false)
    expect(
      shouldDisplayChat({
        isAdamantChat: isAdamantChat(ADELINA_AI_CHAT_ID),
        isStaticChat: isStaticChat(ADELINA_AI_CHAT_ID),
        messagesCount: 2
      })
    ).toBe(true)

    const partnersList = createPartnersListState()
    expect(partnersList[ADELINA_AI_CHAT_ID]?.displayName).toBe('chats.virtual.adelina_title')
    expect(partnersList[BOUNTY_BOT_CHAT_ID]?.displayName).toBe('chats.virtual.bounty_bot_title')
  })
})

describe('isVirtualChat', () => {
  it('returns true only for client-side chats without node history', () => {
    expect(isVirtualChat('chats.virtual.welcome_message_title')).toBe(true)
    expect(isVirtualChat('U15423595369615486571')).toBe(false)
    expect(isVirtualChat('U123456')).toBe(false)
  })
})
