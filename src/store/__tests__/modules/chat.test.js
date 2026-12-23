import { vi, describe, it, beforeEach, afterEach, expect } from 'vitest'

// 1. Mock everything that can trigger side effects first
vi.mock('@/lib/idb/state', () => ({
  restoreState: vi.fn(() => Promise.resolve()),
  saveState: vi.fn(() => Promise.resolve())
}))

vi.mock('@/lib/idb/crypto', () => ({
  encryptPassword: vi.fn(),
  decryptPassword: vi.fn()
}))

// Mock modules that access nodes config
vi.mock('@/lib/nodes/ipfs/index', () => ({ ipfs: {} }))
vi.mock('@/lib/adamant-api', () => ({
  adm: {},
  getPublicKey: vi.fn(),
  getChats: vi.fn(),
  confirmChatHeight: vi.fn(),
  getChatRooms: vi.fn(),
  getChatRoomMessages: vi.fn(),
  signChatMessageTransaction: vi.fn()
}))

import chatModule from '@/store/modules/chat'
import sinon from 'sinon'
import * as admApi from '@/lib/adamant-api'
import * as chatHelpers from '@/lib/chat/helpers'
import adamant from '@/lib/adamant'
import { AllNodesDisabledError, AllNodesOfflineError } from '@/lib/nodes/utils/errors'

import { Cryptos, TransactionStatus as TS } from '@/lib/constants'
import { WELCOME_CHAT_ID } from '@/lib/chat/meta/chat-meta'

const { getters, mutations, actions } = chatModule

const rewireDependency = (name, value) => {
  if (name === 'admApi') {
    Object.entries(value).forEach(([method, impl]) => {
      vi.spyOn(admApi, method).mockImplementation(impl)
    })
    return
  }

  if (['createMessage', 'createAttachment', 'queueMessage', 'queueSignedMessage'].includes(name)) {
    vi.spyOn(chatHelpers, name).mockImplementation(value)
    return
  }

  throw new Error(`Unsupported dependency rewire: ${name}`)
}

chatModule.__Rewire__ = rewireDependency

describe('Store: chat.js', () => {
  let state = null

  beforeEach(() => {
    state = chatModule.state()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  /**
   * Test getters.
   */
  describe('getters', () => {
    /**
     * getters.partners
     */
    describe('getters.partners', () => {
      it('should return empty array when no chats', () => {
        state = {
          chats: {}
        }

        expect(getters.partners(state)).toEqual([])
      })

      it('should return array of partners', () => {
        state = {
          chats: {
            U123456: {},
            U654321: {}
          }
        }

        expect(getters.partners(state)).toEqual(['U123456', 'U654321'])
      })
    })

    /**
     * getters.messages
     */
    describe('getters.messages', () => {
      it('should return empty array', () => {
        state = {
          chats: {
            U123456: {
              messages: []
            }
          }
        }

        expect(getters.messages(state)('U123456')).toEqual([])
      })

      it('should return empty array when no user in chat list', () => {
        state = {
          chats: {
            U123456: {
              messages: []
            }
          }
        }

        expect(getters.messages(state)('U654321')).toEqual([])
      })

      it('should return array of messages', () => {
        state = {
          chats: {
            U123456: {
              messages: [{}, {}] // 2 messages
            }
          }
        }

        expect(getters.messages(state)('U123456')).toEqual([{}, {}])
      })
    })

    describe('getters.hasDisabledAdmNodes', () => {
      it('returns true when at least one ADM node is manually disabled', () => {
        const rootGetters = {
          'nodes/adm': [{ status: 'online' }, { status: 'disabled' }]
        }

        expect(getters.hasDisabledAdmNodes(state, {}, {}, rootGetters)).toBe(true)
      })

      it('returns false when no ADM nodes are disabled', () => {
        const rootGetters = {
          'nodes/adm': [{ status: 'online' }, { status: 'offline' }]
        }

        expect(getters.hasDisabledAdmNodes(state, {}, {}, rootGetters)).toBe(false)
      })
    })

    describe('getters.isNoNodesDialogAllowed', () => {
      it('allows the dialog only when the app is online and at least one ADM node was manually disabled', () => {
        const rootState = { isOnline: true }
        const localGetters = { hasDisabledAdmNodes: true }

        expect(
          getters.isNoNodesDialogAllowed(
            state,
            localGetters,
            rootState
          )(new AllNodesOfflineError('adm'))
        ).toBe(true)

        expect(
          getters.isNoNodesDialogAllowed(
            state,
            localGetters,
            rootState
          )(new AllNodesDisabledError('adm'))
        ).toBe(true)
      })

      it('does not allow the dialog when the user did not disable any ADM nodes', () => {
        const rootState = { isOnline: true }
        const localGetters = { hasDisabledAdmNodes: false }

        expect(
          getters.isNoNodesDialogAllowed(
            state,
            localGetters,
            rootState
          )(new AllNodesOfflineError('adm'))
        ).toBe(false)

        expect(
          getters.isNoNodesDialogAllowed(
            state,
            localGetters,
            rootState
          )(new AllNodesDisabledError('adm'))
        ).toBe(false)
      })
    })

    /**
     * getters.messageById
     */
    describe('getters.messageById', () => {
      const state = {
        chats: {
          U111111: {
            messages: [{ id: 1 }, { id: 2 }, { id: 3 }]
          }
        }
      }
      const messageById = getters.messageById(state, {
        partners: getters.partners(state),
        messages: getters.messages(state)
      })

      it('should return message by id', () => {
        expect(messageById(1)).toEqual({ id: 1 })
        expect(messageById(2)).toEqual({ id: 2 })
        expect(messageById(3)).toEqual({ id: 3 })
      })

      it('should return undefined when message is not found', () => {
        expect(messageById(4)).toEqual(undefined)
      })

      it('should return undefined if typeof id = string', () => {
        expect(messageById('1')).toEqual(undefined)
      })
    })

    /**
     * getters.partnerMessageById
     */
    describe('getters.partnerMessageById', () => {
      const state = {
        chats: {
          U111111: {
            messages: [{ id: 1 }, { id: 2 }, { id: 3 }]
          }
        }
      }
      const partnerMessageById = getters.partnerMessageById(state, {
        messages: getters.messages(state)
      })

      it('should return message by id', () => {
        expect(partnerMessageById('U111111', 1)).toEqual({ id: 1 })
        expect(partnerMessageById('U111111', 2)).toEqual({ id: 2 })
        expect(partnerMessageById('U111111', 3)).toEqual({ id: 3 })
      })

      it('should return undefined when message is not found', () => {
        expect(partnerMessageById('U111111', 4)).toEqual(undefined)
      })

      it('should return undefined if typeof id = string', () => {
        expect(partnerMessageById('U111111', '1')).toEqual(undefined)
      })

      it('should return undefined if user is not in chat list', () => {
        expect(partnerMessageById('U222222', 1)).toEqual(undefined)
      })
    })

    /**
     * getters.lastMessage
     */
    describe('getters.lastMessage', () => {
      it('should return last message', () => {
        // two messages
        expect(
          getters.lastMessage(
            {
              chats: {
                U123456: {
                  messages: ['msg1', 'msg2']
                }
              }
            },
            {
              partners: ['U123456']
            }
          )('U123456')
        ).toBe('msg2')

        // one message
        expect(
          getters.lastMessage(
            {
              chats: {
                U123456: {
                  messages: ['msg1']
                }
              }
            },
            {
              partners: ['U123456']
            }
          )('U123456')
        ).toBe('msg1')
      })

      it('should return `null` when no messages', () => {
        const lastMessage = getters.lastMessage(
          {
            chats: {
              U123456: {
                messages: []
              }
            }
          },
          {
            partners: ['U123456']
          }
        )('U123456')

        expect(lastMessage).toBe(null)
      })

      it('should return `null` when no partner in chat list', () => {
        const lastMessage = getters.lastMessage(
          {
            chats: {
              U123456: {
                messages: []
              }
            }
          },
          {
            partners: ['U654321']
          }
        )('U123456')

        expect(lastMessage).toBe(null)
      })
    })

    /**
     * getters.lastMessageText
     */
    describe('getters.lastMessageText', () => {
      it('should return last message text', () => {
        let lastMessageText = null

        // type `message` or `adm transaction`
        lastMessageText = getters.lastMessageText(
          {},
          {
            lastMessage: () => ({
              message: 'hello world'
            })
          }
        )()
        expect(lastMessageText).toBe('hello world')
      })

      it('should return empty string', () => {
        let lastMessageText = null

        // when `lastMessage = null`
        lastMessageText = getters.lastMessageText(
          {},
          {
            lastMessage: () => null
          }
        )()
        expect(lastMessageText).toBe('')
      })
    })

    /**
     * getters.lastMessageTimestamp
     */
    describe('getters.lastMessageTimestamp', () => {
      it('should return timestamp', () => {
        let timestamp = null

        timestamp = getters.lastMessageTimestamp(
          {},
          {
            lastMessage: () => ({
              timestamp: 3600
            })
          }
        )()

        expect(timestamp).toBe(3600)
      })

      it('should return empty string when `lastMessage = null`', () => {
        let timestamp = null

        timestamp = getters.lastMessageTimestamp(
          {},
          {
            lastMessage: () => null
          }
        )()

        expect(timestamp).toBe('')
      })

      it('should return timestamp when `message.timestamp = 0`', () => {
        let timestamp = null

        timestamp = getters.lastMessageTimestamp(
          {},
          {
            lastMessage: () => ({
              timestamp: 0
            })
          }
        )()

        expect(timestamp).toBe(0)
      })
    })

    /**
     * getters.isPartnerInChatList
     */
    describe('getters.isPartnerInChatList', () => {
      it('should return true or false', () => {
        let isPartnerInChatList = null

        isPartnerInChatList = getters.isPartnerInChatList(
          {},
          {
            partners: ['U123456', 'U654321']
          }
        )

        expect(isPartnerInChatList('U123456')).toBe(true)
        expect(isPartnerInChatList('notInList')).toBe(false) // user not listed
      })
    })

    /**
     * getters.numOfNewMessages
     */
    describe('getters.numOfNewMessages', () => {
      it('should return number of new messages by senderId', () => {
        let numOfNewMessages = null

        numOfNewMessages = getters.numOfNewMessages({
          chats: {
            U123456: {
              numOfNewMessages: 10
            }
          }
        })

        expect(numOfNewMessages('U123456')).toBe(10)
        expect(numOfNewMessages('U654321')).toBe(0) // user not listed
      })
    })

    /**
     * getters.totalNumOfNewMessages
     */
    describe('getters.totalNumOfNewMessages', () => {
      it('should return total number of new messages', () => {
        let total = null

        total = getters.totalNumOfNewMessages({
          chats: {
            U123456: {
              numOfNewMessages: 10
            },
            U654321: {
              numOfNewMessages: 20
            }
          }
        })

        expect(total).toBe(30)
      })

      it('should return 0 when `chats` is empty', () => {
        let total = null

        total = getters.totalNumOfNewMessages({
          chats: {}
        })

        expect(total).toBe(0)
      })
    })

    /**
     * getters.unreadMessages
     */
    describe('getters.unreadMessages', () => {
      it('should return empty array when no chats', () => {
        const partners = []
        const state = {
          chats: {}
        }

        expect(getters.unreadMessages(state, { partners })).toEqual([])
      })

      it('should return empty array when no unread messages', () => {
        const state = {
          chats: {
            U111111: {
              messages: [],
              numOfNewMessages: 0
            },
            U222222: {
              messages: [],
              numOfNewMessages: 0
            }
          }
        }

        const listGetters = {
          partners: getters.partners(state),
          numOfNewMessages: getters.numOfNewMessages(state),
          messages: getters.messages(state)
        }

        expect(getters.unreadMessages(state, listGetters)).toEqual([])
      })

      it('should return empty array when `numOfNewMessages = 0`', () => {
        const state = {
          chats: {
            U111111: {
              messages: [{ id: 1 }, { id: 2 }, { id: 3 }],
              numOfNewMessages: 0
            }
          }
        }

        const listGetters = {
          partners: getters.partners(state),
          numOfNewMessages: getters.numOfNewMessages(state),
          messages: getters.messages(state)
        }

        expect(getters.unreadMessages(state, listGetters)).toEqual([])
      })

      it('should return array of messages', () => {
        const messages = [{ id: 1 }, { id: 2 }, { id: 3 }, { id: 4 }, { id: 5 }, { id: 6 }]

        const state = {
          chats: {
            U111111: {
              messages: [],
              numOfNewMessages: 0
            },
            U222222: {
              messages: [messages[0], messages[1], messages[2]],
              numOfNewMessages: 1
            },
            U333333: {
              messages: [messages[3], messages[4], messages[5]],
              numOfNewMessages: 2
            }
          }
        }

        const listGetters = {
          partners: getters.partners(state),
          numOfNewMessages: getters.numOfNewMessages(state),
          messages: getters.messages(state)
        }

        expect(getters.unreadMessages(state, listGetters)).toEqual([
          messages[2],
          messages[4],
          messages[5]
        ])
      })
    })

    /**
     * getters.lastUnreadMessage
     */
    describe('getters.lastUnreadMessage', () => {
      it('should return null when no messages', () => {
        const unreadMessages = []

        expect(getters.lastUnreadMessage({}, { unreadMessages })).toBe(null)
      })

      it('should return message', () => {
        const unreadMessages = [{ id: 1 }, { id: 2 }, { id: 3 }]

        const lastUnreadMessage = getters.lastUnreadMessage({}, { unreadMessages })

        expect(lastUnreadMessage).toEqual({ id: 3 })
      })
    })

    /**
     * getters.chatOffset
     */
    describe('getters.chatOffset', () => {
      let state = {
        chats: {
          U111111: {
            offset: 0
          }
        }
      }
      const chatOffset = getters.chatOffset(state)

      it('should return chat offset', () => {
        expect(chatOffset('U111111')).toBe(0)
      })

      it('should return `0` for non-existing chat', () => {
        expect(chatOffset('U222222')).toBe(0)
      })
    })

    /**
     * getters.chatPage
     */
    describe('getters.chatPage', () => {
      let state = {
        chats: {
          U111111: {
            page: 0
          }
        }
      }
      const chatPage = getters.chatPage(state)

      it('should return chat page', () => {
        expect(chatPage('U111111')).toBe(0)
      })

      it('should return `0` for non-existing chat', () => {
        expect(chatPage('U222222')).toBe(0)
      })
    })

    /**
     * getters.scrollPosition
     */
    describe('getters.scrollPosition', () => {
      it('should return scrollPosition', () => {
        const state = {
          chats: {
            U111111: {
              scrollPosition: 100
            }
          }
        }

        const scrollPosition = getters.scrollPosition(state)

        expect(scrollPosition('U111111')).toBe(100)
        expect(scrollPosition('U222222')).toBe(false) // non-existing chat
      })
    })
  })

  /**
   * Test mutations.
   */
  describe('mutations', () => {
    /**
     * mutations.setHeight
     */
    describe('mutations.setHeight', () => {
      it('should mutate `lastMessageHeight`', () => {
        const state = {
          lastMessageHeight: 0
        }

        mutations.setHeight(state, 100)

        expect(state.lastMessageHeight).toBe(100)
      })
    })

    /**
     * mutations.setChatOffset
     */
    describe('mutations.setChatOffset', () => {
      let state

      beforeEach(() => {
        state = {
          chats: {
            U111111: {
              offset: 0
            }
          }
        }
      })

      it('should update chat offset', () => {
        mutations.setChatOffset(state, { contactId: 'U111111', offset: 100 })

        expect(state.chats.U111111.offset).toBe(100)
      })
    })

    /**
     * mutations.setChatPage
     */
    describe('mutations.setChatPage', () => {
      let state

      beforeEach(() => {
        state = {
          chats: {
            U111111: {
              page: 0
            }
          }
        }
      })

      it('should update chat page', () => {
        mutations.setChatPage(state, { contactId: 'U111111', page: 100 })

        expect(state.chats.U111111.page).toBe(100)
      })
    })

    /**
     * mutations.setOffset
     */
    describe('mutations.setOffset', () => {
      it('should update `offset`', () => {
        const state = {
          offset: 0
        }

        mutations.setOffset(state, 100)

        expect(state.offset).toBe(100)
      })
    })

    /**
     * mutations.setFulfilled
     */
    describe('mutations.setFulfilled', () => {
      it('should mutate `isFulfilled`', () => {
        const state = {
          isFulfilled: false
        }

        mutations.setFulfilled(state, true)

        expect(state.isFulfilled).toBe(true)
      })
    })

    /**
     * mutations.createEmptyChat
     */
    describe('mutations.createEmptyChat', () => {
      it('should create empty chat', () => {
        const state = {
          chats: {}
        }

        mutations.createEmptyChat(state, 'U123456')

        expect(state.chats).toEqual({
          U123456: {
            messages: [],
            numOfNewMessages: 0,
            offset: 0,
            page: 0
          }
        })
      })
    })

    /**
     * mutations.pushMessage
     */
    describe('mutations.pushMessage', () => {
      it('reconciles a changed ADM counterparty against the original ID without creating another chat', () => {
        const original = {
          id: 'adm-1',
          type: 'ADM',
          senderId: 'U111111',
          recipientId: 'U123456',
          amount: 10_000_000,
          status: TS.REGISTERED,
          confirmations: 0,
          height: 0
        }
        const state = { chats: { U111111: { messages: [original], numOfNewMessages: 1 } } }
        mutations.pushMessage(state, {
          message: {
            ...original,
            senderId: 'U999999',
            confirmations: 1,
            height: 123,
            status: TS.CONFIRMED
          },
          userId: 'U123456',
          markAsUnread: true
        })
        expect(original.status).toBe(TS.INVALID)
        expect(original.senderId).toBe('U111111')
        expect(original.confirmations).toBe(1)
        expect(Object.keys(state.chats)).toEqual(['U111111'])
        expect(state.chats.U111111.numOfNewMessages).toBe(1)
      })
      it('should push message to specific chat by senderId', () => {
        const state = {
          chats: {
            U111111: {
              messages: []
            },
            U222222: {
              messages: []
            }
          }
        }

        const userId = 'U123456' // my address
        const partnerId = 'U111111'

        // U111111 => me
        mutations.pushMessage(state, {
          message: {
            id: '1',
            senderId: partnerId,
            recipientId: userId,
            message: 'hello'
          },
          userId
        })

        // me => U111111
        mutations.pushMessage(state, {
          message: {
            id: '2',
            senderId: userId,
            recipientId: partnerId,
            message: 'hi'
          },
          userId
        })

        expect(state.chats.U111111.messages).toEqual([
          {
            id: '1',
            senderId: partnerId,
            recipientId: userId,
            message: 'hello'
          },
          {
            id: '2',
            senderId: userId,
            recipientId: partnerId,
            message: 'hi'
          }
        ])
      })

      it('should create empty chat if the partner is not in chat list', () => {
        const state = {
          chats: {
            U111111: {
              messages: []
            },
            U222222: {
              messages: []
            }
          }
        }

        const userId = 'U123456' // my address
        const partnerId = 'U333333' // partner is not in chat list

        // me => U333333
        mutations.pushMessage(state, {
          message: {
            senderId: userId,
            recipientId: partnerId,
            message: 'hello'
          },
          userId
        })

        expect(state.chats.U333333.messages).toEqual([
          {
            senderId: userId,
            recipientId: partnerId,
            message: 'hello'
          }
        ])
      })

      it('should increment `numOfNewMessages` when `message.height > state.lastMessageHeight`', () => {
        const state = {
          chats: {
            U111111: {
              messages: [],
              numOfNewMessages: 0
            }
          },
          lastMessageHeight: 1
        }

        const userId = 'U123456' // my address
        const partnerId = 'U111111' // partner address

        // message 1
        mutations.pushMessage(state, {
          message: {
            id: '1',
            senderId: partnerId,
            recipientId: userId,
            message: 'message 1',
            height: 2
          },
          userId
        })

        expect(state.chats.U111111.numOfNewMessages).toBe(1)

        // message 2
        mutations.pushMessage(state, {
          message: {
            id: '2',
            senderId: partnerId,
            recipientId: userId,
            message: 'message 2',
            height: 2
          },
          userId
        })

        expect(state.chats.U111111.numOfNewMessages).toBe(2)
      })

      it('should not increment `numOfNewMessages` when `state.lastMessageHeight === 0`', () => {
        const state = {
          chats: {
            U111111: {
              messages: [],
              numOfNewMessages: 0
            }
          },
          lastMessageHeight: 0
        }

        const userId = 'U123456' // my address
        const partnerId = 'U111111' // partner address

        mutations.pushMessage(state, {
          message: {
            id: '1',
            senderId: partnerId,
            recipientId: userId,
            message: 'message 1',
            height: 2
          },
          userId
        })

        expect(state.chats.U111111.numOfNewMessages).toBe(0)
      })

      it('marks an explicitly new incoming transfer as unread when its height is zero', () => {
        const state = {
          chats: {
            U111111: {
              messages: [],
              numOfNewMessages: 0
            }
          },
          lastMessageHeight: 0
        }

        mutations.pushMessage(state, {
          message: {
            id: 'direct-adm-id',
            senderId: 'U111111',
            recipientId: 'U123456',
            type: 'ADM',
            height: 0
          },
          userId: 'U123456',
          markAsUnread: true
        })

        mutations.pushMessage(state, {
          message: {
            id: 'direct-adm-id',
            senderId: 'U111111',
            recipientId: 'U123456',
            type: 'ADM',
            height: 1
          },
          userId: 'U123456',
          markAsUnread: true
        })

        expect(state.chats.U111111.numOfNewMessages).toBe(1)
      })

      it('should not duplicate local messages added directly when `getNewMessages`', () => {
        const state = {
          chats: {
            U111111: {
              messages: [],
              numOfNewMessages: 0
            }
          }
        }

        const userId = 'U123456'
        const partnerId = 'U111111'
        const messageObject = {
          message: {
            id: '1',
            senderId: partnerId,
            recipientId: userId,
            message: 'message 1'
          },
          userId
        }

        mutations.pushMessage(state, messageObject)
        mutations.pushMessage(state, messageObject) // duplicate

        expect(state.chats.U111111.messages.length).toBe(1)
      })

      it('marks a provisional ADM transfer invalid when REST value fields differ', () => {
        const state = {
          chats: {
            U111111: {
              messages: [],
              numOfNewMessages: 0
            }
          }
        }
        const provisionalTransfer = {
          id: 'direct-adm-id',
          senderId: 'U111111',
          recipientId: 'U123456',
          type: Cryptos.ADM,
          amount: 10_000_000_000,
          message: 'fabricated socket comment',
          status: TS.REGISTERED,
          confirmations: 0,
          height: 0
        }
        const reconciledTransfer = {
          ...provisionalTransfer,
          amount: 10_000_000,
          message: '',
          status: TS.CONFIRMED,
          height: 123,
          confirmations: 1
        }

        mutations.pushMessage(state, {
          message: provisionalTransfer,
          userId: 'U123456'
        })
        mutations.pushMessage(state, {
          message: reconciledTransfer,
          userId: 'U123456'
        })

        expect(state.chats.U111111.messages).toEqual([
          {
            ...provisionalTransfer,
            status: TS.INVALID,
            height: 123,
            confirmations: 1
          }
        ])
      })

      it('confirms a provisional ADM transfer only when REST value fields match', () => {
        const state = {
          chats: {
            U111111: {
              messages: [],
              numOfNewMessages: 0
            }
          }
        }
        const provisionalTransfer = {
          id: 'direct-adm-id',
          senderId: 'U111111',
          recipientId: 'U123456',
          type: Cryptos.ADM,
          amount: 10_000_000,
          message: '',
          status: TS.REGISTERED,
          confirmations: 0,
          height: 0
        }

        mutations.pushMessage(state, {
          message: provisionalTransfer,
          userId: 'U123456'
        })
        mutations.pushMessage(state, {
          message: {
            ...provisionalTransfer,
            status: TS.CONFIRMED,
            confirmations: 1,
            height: 123
          },
          userId: 'U123456'
        })

        expect(state.chats.U111111.messages).toEqual([
          {
            ...provisionalTransfer,
            status: TS.CONFIRMED,
            confirmations: 1,
            height: 123
          }
        ])
      })
    })

    /**
     * mutations.markAsRead
     */
    describe('mutations.markAsRead', () => {
      it('should reset `chat.numOfNewMessages`', () => {
        const state = {
          chats: {
            U123456: {
              numOfNewMessages: 100
            }
          }
        }

        mutations.markAsRead(state, 'U123456')

        expect(state.chats.U123456.numOfNewMessages).toBe(0)
      })
    })

    /**
     * mutations.markAllAsRead
     */
    describe('mutations.markAllAsRead', () => {
      it('should reset `chat.numOfNewMessages` for all chats', () => {
        const state = {
          chats: {
            U111111: {
              numOfNewMessages: 100
            },
            U222222: {
              numOfNewMessages: 200
            }
          }
        }

        mutations.markAllAsRead(state)

        expect(state.chats.U111111.numOfNewMessages).toBe(0)
        expect(state.chats.U222222.numOfNewMessages).toBe(0)
      })
    })

    /**
     * mutations.updateMessage
     */
    describe('mutations.updateMessage', () => {
      it('should update `message.id` & `message.status`', () => {
        const partnerId = 'U123456'
        const messages = [
          {
            id: 'localId1',
            status: TS.PENDING
          },
          {
            id: 'localId2',
            status: TS.PENDING
          }
        ]
        const state = {
          chats: {
            [partnerId]: {
              messages
            }
          }
        }

        // update message 1
        mutations.updateMessage(state, {
          partnerId,
          id: 'localId1',
          realId: 'realId1',
          status: TS.REGISTERED
        })

        // update message 2
        mutations.updateMessage(state, {
          partnerId,
          id: 'localId2',
          realId: 'realId2',
          status: TS.REGISTERED
        })

        expect(messages).toEqual([
          {
            id: 'realId1',
            status: TS.REGISTERED
          },
          {
            id: 'realId2',
            status: TS.REGISTERED
          }
        ])
      })
    })

    describe('mutations.updateCryptoTransferMessage', () => {
      it('should update crypto transfer live status without changing chat ordering timestamp', () => {
        const partnerId = 'U123456'
        const originalTimestamp = 1_710_000_000_000
        const messages = [
          {
            id: 'localId1',
            hash: 'dash-hash',
            timestamp: originalTimestamp,
            status: TS.PENDING
          }
        ]
        const state = {
          chats: {
            [partnerId]: {
              messages
            }
          }
        }

        mutations.updateCryptoTransferMessage(state, {
          partnerId,
          hash: 'dash-hash',
          status: TS.REGISTERED,
          confirmations: 0,
          instantsend: true
        })

        expect(messages).toEqual([
          {
            id: 'localId1',
            hash: 'dash-hash',
            timestamp: originalTimestamp,
            status: TS.REGISTERED,
            confirmations: 0,
            instantsend: true
          }
        ])
      })
    })

    /**
     * mutations.createAdamantChats
     */
    describe('mutations.createAdamantChats', () => {
      it('should push ADAMANT chats to state.chats', () => {
        const state = {
          chats: {}
        }

        mutations.createAdamantChats(state)

        expect(state.chats['chats.virtual.welcome_message_title']).toBeTruthy() // Welcome ADAMANT
        expect(state.chats['U5149447931090026688']).toBeTruthy() // ADAMANT Exchange Bot
        expect(state.chats['U1644771796259136854']).toBeTruthy() // ADAMANT Bounty Bot
        expect(state.chats['U380651761819723095']).toBeTruthy() // ADAMANT Donate Bot
        expect(state.chats['U11138426591213238985']).toBeTruthy() // Adelina AI
      })
    })

    /**
     * mutations.updateScrollPosition
     */
    describe('mutations.updateScrollPosition', () => {
      it('should update scroll position', () => {
        const state = {
          chats: {
            U111111: {
              scrollPosition: undefined
            }
          }
        }

        const contactId = 'U111111'
        const scrollPosition = 1000

        mutations.updateScrollPosition(state, { contactId, scrollPosition })

        expect(state.chats.U111111.scrollPosition).toBe(scrollPosition)
      })
    })

    /**
     * mutations.reset
     */
    describe('mutations.reset', () => {
      it('should reset state', () => {
        const state = {
          chats: { U123456: {} },
          lastMessageHeight: 1000,
          syncedTimestamp: 1000,
          isFulfilled: true
        }

        mutations.reset(state)

        expect(state).toEqual({
          chats: {},
          lastMessageHeight: 0,
          postponedMessages: [],
          syncedTimestamp: 0,
          isFulfilled: false,
          offset: 0,
          isInitialChatListEmpty: false,
          noActiveNodesDialog: undefined,
          newChats: {},
          chatsActualUntil: 0,
          pendingMessages: {}
        })
      })
    })

    describe('mutations.setNoActiveNodesDialog', () => {
      it('does not reopen the dialog after it was already closed in the same session', () => {
        const state = {
          noActiveNodesDialog: false
        }

        mutations.setNoActiveNodesDialog(state, { value: true })

        expect(state.noActiveNodesDialog).toBe(false)
      })

      it('reopens the dialog after sending when ADM nodes were manually disabled', () => {
        const state = {
          noActiveNodesDialog: false
        }

        mutations.setNoActiveNodesDialog(state, {
          value: true,
          afterSendingMessage: true
        })

        expect(state.noActiveNodesDialog).toBe(true)
      })
    })
  })

  /**
   * Test actions.
   */
  describe('actions', () => {
    /**
     * actions.loadChats
     */
    describe('actions.loadChats', () => {
      it('should commit and dispatch after success response', async () => {
        // mock `admApi.getChatRooms` method
        chatModule.__Rewire__('admApi', {
          getChatRooms: () =>
            Promise.resolve({
              messages: [],
              lastMessageHeight: 100,
              fetchedCount: 12
            })
        })

        const state = {
          lastMessageHeight: 0
        }
        const rootState = {
          address: 'U123456'
        }

        const commit = sinon.spy()
        const dispatch = sinon.spy()

        await actions.loadChats({ state, commit, dispatch, rootState }, { perPage: 50 })

        expect(commit.args).toEqual([
          ['setFulfilled', false],
          ['setOffset', 12],
          ['setInitialChatListEmpty', false],
          ['setFulfilled', true]
        ])

        expect(dispatch.args).toEqual([['pushMessages', []]])
        expect(admApi.getChatRooms).toHaveBeenCalledWith('U123456', { limit: 50 })
      })

      it('advances the initial offset when the first page contains only hidden signals', async () => {
        chatModule.__Rewire__('admApi', {
          getChatRooms: () =>
            Promise.resolve({
              messages: [],
              lastMessageHeight: 0,
              fetchedCount: 25
            })
        })

        const commit = sinon.spy()
        const dispatch = sinon.spy()

        await actions.loadChats(
          {
            commit,
            dispatch,
            rootState: { address: 'U123456' }
          },
          { perPage: 25 }
        )

        expect(commit.args).toEqual([
          ['setFulfilled', false],
          ['setOffset', 25],
          ['setInitialChatListEmpty', false],
          ['setFulfilled', true]
        ])
        expect(dispatch.args).toEqual([['pushMessages', []]])
      })

      it('remembers that the first chat list page of a new account is empty', async () => {
        chatModule.__Rewire__('admApi', {
          getChatRooms: () =>
            Promise.resolve({
              messages: [],
              lastMessageHeight: 0,
              fetchedCount: 0
            })
        })

        const commit = sinon.spy()
        const dispatch = sinon.spy()

        await actions.loadChats({ commit, dispatch, rootState: { address: 'U123456' } })

        expect(commit.args).toEqual([
          ['setFulfilled', false],
          ['setInitialChatListEmpty', true],
          ['setFulfilled', true]
        ])
        expect(dispatch.args).toEqual([['pushMessages', []]])
      })

      it('shows the no-active-nodes dialog only when the user manually disabled at least one ADM node', async () => {
        chatModule.__Rewire__('admApi', {
          getChatRooms: () => Promise.reject(new AllNodesDisabledError('adm'))
        })

        const commit = sinon.spy()
        const dispatch = sinon.spy()

        await actions.loadChats(
          {
            commit,
            dispatch,
            rootState: { address: 'U123456' },
            getters: {
              isNoNodesDialogAllowed: () => false
            }
          },
          { perPage: 50 }
        )

        expect(commit.args).toEqual([['setFulfilled', false]])
      })

      it('shows the no-active-nodes dialog once when the condition is satisfied', async () => {
        chatModule.__Rewire__('admApi', {
          getChatRooms: () => Promise.reject(new AllNodesDisabledError('adm'))
        })

        const commit = sinon.spy()
        const dispatch = sinon.spy()

        await actions.loadChats(
          {
            commit,
            dispatch,
            rootState: { address: 'U123456' },
            getters: {
              isNoNodesDialogAllowed: () => true
            }
          },
          { perPage: 50 }
        )

        expect(commit.args).toEqual([
          ['setFulfilled', false],
          ['setNoActiveNodesDialog', { value: true }]
        ])
      })
    })

    /**
     * actions.loadChatsPaged
     */
    describe('actions.loadChatsPaged', () => {
      it('should resolve', async () => {
        // mock `admApi.getChatRooms` method
        chatModule.__Rewire__('admApi', {
          getChatRooms: () =>
            Promise.resolve({
              messages: [1, 2, 3],
              fetchedCount: 50
            })
        })

        const state = {
          offset: 10
        }
        const rootState = {
          address: 'U123456'
        }

        const commit = sinon.spy()
        const dispatch = sinon.spy()

        await actions.loadChatsPaged({ commit, dispatch, rootState, state }, { perPage: 50 })

        expect(dispatch.args).toEqual([['pushMessages', [1, 2, 3]]])

        expect(commit.args).toEqual([
          ['setOffset', 55] // offset: 10 - overlap: 5 + perPage: 50
        ])
      })

      it('should reject when no more chats', async () => {
        const state = {
          offset: -1
        }

        await expect(actions.loadChatsPaged({ state })).rejects.toEqual(new Error('No more chats'))
      })

      it('advances the offset when a page contains only hidden protocol messages', async () => {
        chatModule.__Rewire__('admApi', {
          getChatRooms: () => Promise.resolve({ messages: [], fetchedCount: 25 })
        })

        const commit = sinon.spy()
        const dispatch = sinon.spy()

        await actions.loadChatsPaged(
          {
            commit,
            dispatch,
            rootState: { address: 'U123456' },
            state: { offset: 10 }
          },
          { perPage: 25 }
        )

        expect(dispatch.args).toEqual([['pushMessages', []]])
        expect(commit.args).toEqual([['setOffset', 30]])
      })

      it('stops pagination when the raw fetched count is missing', async () => {
        chatModule.__Rewire__('admApi', {
          getChatRooms: () => Promise.resolve({ messages: [] })
        })

        const commit = sinon.spy()
        const dispatch = sinon.spy()

        await actions.loadChatsPaged({
          commit,
          dispatch,
          rootState: { address: 'U123456' },
          state: { offset: 10 }
        })

        expect(dispatch.args).toEqual([['pushMessages', []]])
        expect(commit.args).toEqual([['setOffset', -1]])
      })
    })

    /**
     * actions.getChatRoomMessages
     */
    describe('actions.getChatRoomMessages', () => {
      const rootState = {
        address: 'U111111'
      }
      const contactId = 'U222222'

      it('should unshift messages and set chat `height`', async () => {
        // mock `admApi.getChatRoomMessages` method
        chatModule.__Rewire__('admApi', {
          getChatRoomMessages: () =>
            Promise.resolve({
              messages: [1, 2, 3],
              lastOffset: 25
            })
        })

        const commit = sinon.spy()
        const dispatch = sinon.spy()
        const perPage = 25
        const getters = {
          chatOffset: () => 0,
          chatPage: () => 0
        }

        await actions.getChatRoomMessages(
          { rootState, dispatch, commit, getters },
          { contactId, perPage }
        )

        expect(dispatch.args).toEqual([['unshiftMessages', [1, 2, 3]]])

        expect(commit.args).toEqual([
          ['setChatOffset', { contactId, offset: perPage }],
          ['setChatPage', { contactId, page: 1 }]
        ])
      })

      it('should reject when no more messages', async () => {
        // mock `admApi.getChatRoomMessages` method
        chatModule.__Rewire__('admApi', {
          getChatRoomMessages: () =>
            Promise.resolve({
              messages: [1, 2, 3]
            })
        })

        const getters = {
          chatOffset: () => -1,
          chatPage: () => 0
        }

        await expect(
          actions.getChatRoomMessages({ rootState, getters }, { contactId })
        ).rejects.toEqual(new Error('No more messages'))
      })

      it('does not request history for a client-side virtual chat', async () => {
        const commit = sinon.spy()
        const dispatch = sinon.spy()
        const request = vi.mocked(admApi.getChatRoomMessages)
        request.mockClear()

        await actions.getChatRoomMessages(
          {
            rootState,
            dispatch,
            commit,
            getters: {
              chatOffset: () => 0,
              chatPage: () => 0
            }
          },
          { contactId: WELCOME_CHAT_ID }
        )

        expect(request).not.toHaveBeenCalled()
        expect(dispatch.notCalled).toBe(true)
        expect(commit.args).toEqual([['setChatOffset', { contactId: WELCOME_CHAT_ID, offset: -1 }]])
      })
    })

    /**
     * actions.pushMessages
     */
    describe('actions.pushMessages', () => {
      it('ignores forged rich payloads on direct ADM transfers', () => {
        const message = chatHelpers.normalizeMessage({
          id: 'direct',
          type: 0,
          amount: 10_000_000,
          confirmations: 0,
          message: { type: 'btc_transaction', amount: '100', hash: 'fake-hash' }
        })
        expect(message).toMatchObject({
          type: 'ADM',
          hash: 'direct',
          amount: 10_000_000,
          message: '',
          status: TS.REGISTERED
        })
      })

      it('does not confirm a third-party rich transfer using the enclosing ADM confirmations', () => {
        const message = chatHelpers.normalizeMessage({
          id: 'rich',
          type: 8,
          amount: 10_000_000,
          confirmations: 2,
          message: { type: 'btc_transaction', amount: '1', hash: 'btc-hash' }
        })
        expect(message).toMatchObject({ type: 'BTC', status: TS.PENDING })
      })
      it('should commit(pushMessage) n times', () => {
        const commit = sinon.spy()
        const dispatch = sinon.spy()
        const rootState = {
          address: 'U123456'
        }
        const messages = [
          { id: 1, senderId: 'U123456', recipientId: 'U111111' },
          { id: 2, senderId: 'U123456', recipientId: 'U222222' },
          { id: 3, senderId: 'U123456', recipientId: 'U333333' }
        ] // 3 times

        actions.pushMessages({ commit, rootState, dispatch }, messages)

        expect(commit.callCount).toBe(3)
        expect(dispatch.calledOnce).toBe(true)
        expect(dispatch.args[0][0]).toBe('botCommands/reInitCommands')
        expect(dispatch.args[0][2]).toEqual({ root: true })
      })

      it('should commit(pushMessage) 0 times', () => {
        const commit = sinon.spy()
        const dispatch = sinon.spy()
        const rootState = {
          address: 'U123456'
        }
        const messages = []

        actions.pushMessages({ commit, rootState, dispatch }, messages)

        expect(commit.callCount).toBe(0)
        expect(dispatch.calledOnce).toBe(true)
        expect(dispatch.args[0][0]).toBe('botCommands/reInitCommands')
        expect(dispatch.args[0][2]).toEqual({ root: true })
      })

      it('filters signal messages before normalization and bot command processing', () => {
        const commit = sinon.spy()
        const dispatch = sinon.spy()
        const rootState = { address: 'U123456' }
        const visibleMessage = {
          id: 1,
          senderId: 'U123456',
          recipientId: 'U111111',
          asset: { chat: { type: 1 } }
        }
        const signalMessage = {
          id: 2,
          senderId: 'U123456',
          recipientId: 'U111111',
          asset: { chat: { type: 3 } }
        }

        actions.pushMessages({ commit, rootState, dispatch }, [signalMessage, visibleMessage])

        expect(commit.callCount).toBe(1)
        expect(dispatch.args[0][1]).toHaveLength(1)
        expect(dispatch.args[0][1][0].id).toBe(visibleMessage.id)
      })

      it('normalizes an incoming direct ADM transfer for insertion into its chat', () => {
        const commit = sinon.spy()
        const dispatch = sinon.spy()
        const rootState = { address: 'U123456' }
        const directAdmTransfer = {
          id: 'direct-adm-id',
          type: 0,
          height: 100,
          confirmations: 1,
          timestamp: 1_710_000_000,
          senderId: 'U222222',
          recipientId: 'U123456',
          amount: 100_000_000,
          message: 'fabricated direct-transfer comment'
        }

        actions.pushMessages({ commit, rootState, dispatch }, [directAdmTransfer])

        expect(commit.args).toEqual([
          [
            'pushMessage',
            {
              message: expect.objectContaining({
                id: 'direct-adm-id',
                hash: 'direct-adm-id',
                type: 'ADM',
                status: TS.REGISTERED,
                senderId: 'U222222',
                recipientId: 'U123456',
                message: ''
              }),
              userId: 'U123456'
            }
          ]
        ])
      })

      it('keeps a mined ADM transfer registered until REST reports a confirmation', () => {
        const commit = sinon.spy()
        const dispatch = sinon.spy()
        const rootState = { address: 'U123456' }

        actions.pushMessages({ commit, rootState, dispatch }, [
          {
            id: 'unconfirmed-adm-id',
            type: 0,
            height: 100,
            confirmations: 0,
            status: TS.CONFIRMED,
            timestamp: 1_710_000_000,
            senderId: 'U222222',
            recipientId: 'U123456',
            amount: 100_000_000
          }
        ])

        expect(commit.args[0][1].message.status).toBe(TS.REGISTERED)
      })
    })

    describe('actions.pushNewMessages', () => {
      it('marks incoming direct ADM transfers as unread explicitly', () => {
        const commit = sinon.spy()
        const dispatch = sinon.spy()
        const rootState = { address: 'U123456' }
        const directAdmTransfer = {
          id: 'direct-adm-id',
          type: 0,
          height: 0,
          timestamp: 1_710_000_000,
          senderId: 'U222222',
          recipientId: 'U123456',
          amount: 10_000_000
        }

        actions.pushNewMessages({ commit, rootState, dispatch }, [directAdmTransfer])

        expect(commit.args).toEqual([
          [
            'pushMessage',
            {
              message: expect.objectContaining({
                id: 'direct-adm-id',
                type: 'ADM',
                status: TS.REGISTERED
              }),
              userId: 'U123456',
              markAsUnread: true
            }
          ]
        ])
      })
    })

    /**
     * actions.getNewMessages
     */
    describe('actions.getNewMessages', () => {
      it('should reject promise when `state.isFulfilled = false`', async () => {
        const state = {
          isFulfilled: false
        }

        await expect(actions.getNewMessages({ state })).rejects.toEqual(
          new Error('Chat is not fulfilled')
        )
      })

      it('marks polling results as new after an empty initial chat list was paged to the end', async () => {
        chatModule.__Rewire__('admApi', {
          getChats: () =>
            Promise.resolve({
              transactions: [{ id: 'first-message' }],
              fetchedCount: 1,
              rows: [],
              postponed: [],
              highestTransaction: { id: '1', height: 0 },
              nodeTimestamp: 1
            }),
          confirmChatHeight: () => Promise.resolve(0)
        })

        const state = {
          isFulfilled: true,
          lastMessageHeight: 0,
          offset: -1,
          isInitialChatListEmpty: true
        }
        const getters = {
          chatsActualityTimeout: 1000
        }
        const commit = sinon.spy()
        const dispatch = sinon.spy()

        await expect(actions.getNewMessages({ getters, state, commit, dispatch })).resolves.toEqual(
          undefined
        )
        expect(commit.args).toEqual([['setChatsActualUntil', expect.any(Number)]])
        expect(dispatch.args).toEqual([['pushNewMessages', [{ id: 'first-message' }]]])
      })

      it('does not mark recovered history unread when the initial page was filtered', async () => {
        chatModule.__Rewire__('admApi', {
          getChats: () =>
            Promise.resolve({
              transactions: [{ id: 'historical-message' }],
              fetchedCount: 1,
              rows: [],
              postponed: [],
              highestTransaction: { id: '1', height: 100 },
              nodeTimestamp: 1
            }),
          confirmChatHeight: () => Promise.resolve(100)
        })

        const state = {
          isFulfilled: true,
          lastMessageHeight: 0,
          offset: 25,
          isInitialChatListEmpty: false
        }
        const getters = {
          chatsActualityTimeout: 1000
        }
        const commit = sinon.spy()
        const dispatch = sinon.spy()

        await actions.getNewMessages({ getters, state, commit, dispatch })

        expect(dispatch.args).toEqual([['pushMessages', [{ id: 'historical-message' }]]])
        expect(commit.args).toEqual([
          ['setChatsActualUntil', expect.any(Number)],
          ['setHeight', 100]
        ])
      })

      it('should dispatch `pushNewMessages` & commit `setHeight`', async () => {
        chatModule.__Rewire__('admApi', {
          getChats: () =>
            Promise.resolve({
              transactions: [{ id: 'new-message' }],
              fetchedCount: 1,
              rows: [],
              postponed: [],
              highestTransaction: { id: '1', height: 101 },
              nodeTimestamp: 1
            }),
          confirmChatHeight: () => Promise.resolve(101)
        })

        const state = {
          isFulfilled: true,
          lastMessageHeight: 100
        }
        const getters = {
          chatsActualityTimeout: 1000
        }
        const commit = sinon.spy()
        const dispatch = sinon.spy()

        await expect(actions.getNewMessages({ getters, state, commit, dispatch })).resolves.toEqual(
          undefined
        )
        expect(commit.args).toEqual([
          ['setChatsActualUntil', expect.any(Number)],
          ['setHeight', 101]
        ])
        expect(dispatch.args).toEqual([['pushNewMessages', [{ id: 'new-message' }]]])
      })
    })

    describe('actions.startInterval/stopInterval', () => {
      it('should not schedule next polling after stopInterval when request is in-flight', async () => {
        vi.useFakeTimers()

        let resolveRequest
        const request = new Promise((resolve) => {
          resolveRequest = resolve
        })

        const dispatch = vi.fn((action) => {
          if (action === 'getNewMessages') {
            return request
          }

          return Promise.resolve()
        })
        const getters = {
          chatsPollingTimeout: 1000
        }

        actions.startInterval.handler({ dispatch, getters })

        expect(dispatch).toHaveBeenCalledTimes(1)
        expect(dispatch).toHaveBeenCalledWith('getNewMessages')

        actions.stopInterval.handler()
        resolveRequest()

        await Promise.resolve()
        await Promise.resolve()
        vi.runOnlyPendingTimers()

        expect(dispatch).toHaveBeenCalledTimes(1)

        vi.useRealTimers()
      })
    })

    /**
     * actions.createChat
     */
    describe('actions.createChat', () => {
      it('should throw error when invalid user address', async () => {
        const promise = actions.createChat(
          { commit: null },
          {
            partnerId: 'invalid user id'
          }
        )

        await expect(promise).rejects.toEqual(new Error('Invalid user address'))
      })

      it('should resolve and create chat without `partnerName`', async () => {
        // mock & replace `admApi.getPublicKey` dependency
        chatModule.__Rewire__('admApi', {
          getPublicKey: () => Promise.resolve('public key')
        })

        const partnerId = 'U111111'

        const commit = sinon.spy()

        await expect(actions.createChat({ commit }, { partnerId })).resolves.toEqual('public key')

        expect(commit.args).toEqual([
          ['createEmptyChat', partnerId],
          ['removeNewChat', partnerId]
        ])
      })

      it('should resolve and create chat with `partnerName`', async () => {
        // mock & replace `admApi.getPublicKey` dependency
        chatModule.__Rewire__('admApi', {
          getPublicKey: () => Promise.resolve('public key')
        })

        const partnerId = 'U111111'
        const partnerName = 'Rick Sanchez'

        const commit = sinon.spy()

        await expect(actions.createChat({ commit }, { partnerId, partnerName })).resolves.toEqual(
          'public key'
        )

        expect(commit.args).toEqual([
          [
            'partners/displayName',
            { partner: partnerId, displayName: partnerName },
            { root: true }
          ],
          ['createEmptyChat', partnerId],
          ['removeNewChat', partnerId]
        ])
      })
    })

    /**
     * actions.sendMessage
     */
    describe('actions.sendMessage', () => {
      const userId = 'U111111'
      const recipientId = 'U222222'
      const message = 'hello world'

      it('should update message status when rejected', async () => {
        const messageObject = {
          id: '1',
          message: 'hello world',
          status: TS.PENDING
        }

        // mock & replace send message dependencies
        chatModule.__Rewire__('admApi', {
          signChatMessageTransaction: () => ({ signature: 'mock-signature' })
        })
        vi.spyOn(adamant, 'getTransactionId').mockReturnValue(messageObject.id)
        chatModule.__Rewire__('createMessage', () => messageObject)
        chatModule.__Rewire__('queueSignedMessage', () =>
          Promise.reject(new Error('Message rejected'))
        )

        const commit = sinon.spy()
        const dispatch = sinon.spy()
        const rootState = {
          address: userId
        }
        const getters = {
          isNoNodesDialogAllowed: () => false
        }

        const promise = actions.sendMessage(
          { commit, rootState, dispatch, getters },
          { message, recipientId }
        )
        await expect(promise).rejects.toEqual(new Error('Message rejected'))

        expect(commit.args).toEqual([
          ['pushMessage', { message: messageObject, userId }],
          [
            'updateMessage',
            {
              id: messageObject.id,
              status: TS.REJECTED,
              partnerId: recipientId
            }
          ]
        ])
      })

      it('reopens the no-active-nodes dialog when sending fails after it was already shown earlier in the session', async () => {
        const messageObject = {
          id: '1',
          message: 'hello world',
          status: TS.PENDING
        }

        chatModule.__Rewire__('admApi', {
          signChatMessageTransaction: () => ({ signature: 'mock-signature' })
        })
        vi.spyOn(adamant, 'getTransactionId').mockReturnValue(messageObject.id)
        chatModule.__Rewire__('createMessage', () => messageObject)
        chatModule.__Rewire__('queueSignedMessage', () =>
          Promise.reject(new AllNodesDisabledError('adm'))
        )

        const commit = sinon.spy()
        const dispatch = sinon.spy()
        const rootState = {
          address: userId
        }
        const getters = {
          isNoNodesDialogAllowed: () => true
        }

        const promise = actions.sendMessage(
          { commit, rootState, dispatch, getters },
          { message, recipientId }
        )
        await expect(promise).rejects.toEqual(new AllNodesDisabledError('adm'))

        expect(commit.args).toEqual([
          ['pushMessage', { message: messageObject, userId }],
          ['setNoActiveNodesDialog', { value: true, afterSendingMessage: true }],
          [
            'updateMessage',
            {
              id: messageObject.id,
              status: TS.REJECTED,
              partnerId: recipientId
            }
          ]
        ])
      })

      it('keeps offline sends pending without forcing an extra connection snackbar', async () => {
        const messageObject = {
          id: '1',
          message: 'hello world',
          status: TS.PENDING
        }

        chatModule.__Rewire__('admApi', {
          signChatMessageTransaction: () => ({ signature: 'mock-signature' })
        })
        vi.spyOn(adamant, 'getTransactionId').mockReturnValue(messageObject.id)
        chatModule.__Rewire__('createMessage', () => messageObject)
        chatModule.__Rewire__('queueSignedMessage', () =>
          Promise.reject(new AllNodesOfflineError('adm'))
        )

        const commit = sinon.spy()
        const dispatch = sinon.spy()
        const rootState = {
          address: userId
        }
        const getters = {
          isNoNodesDialogAllowed: () => false
        }

        const promise = actions.sendMessage(
          { commit, rootState, dispatch, getters },
          { message, recipientId }
        )
        await expect(promise).rejects.toEqual(new AllNodesOfflineError('adm'))

        expect(commit.args).toEqual([
          ['pushMessage', { message: messageObject, userId }],
          [
            'addPendingMessage',
            expect.objectContaining({
              messageId: messageObject.id,
              recipientId
            })
          ],
          [
            'updateMessage',
            {
              id: messageObject.id,
              status: TS.PENDING,
              partnerId: recipientId
            }
          ]
        ])
        expect(
          dispatch.args.some(
            ([type, payload]) =>
              type === 'snackbar/show' && payload?.message === 'connection.offline'
          )
        ).toBe(false)
      })

      it('should update message status to `REGISTERED`', async () => {
        const messageObject = {
          id: '1',
          message: 'hello world',
          status: TS.PENDING
        }
        const transactionId = 't1'

        // mock & replace send message dependencies
        chatModule.__Rewire__('admApi', {
          signChatMessageTransaction: () => ({ signature: 'mock-signature' })
        })
        vi.spyOn(adamant, 'getTransactionId').mockReturnValue(messageObject.id)
        chatModule.__Rewire__('createMessage', () => messageObject)
        chatModule.__Rewire__('queueSignedMessage', () =>
          Promise.resolve({ success: true, transactionId })
        )

        const commit = sinon.spy()
        const dispatch = sinon.spy()
        const rootState = {
          address: userId
        }
        const getters = {
          isNoNodesDialogAllowed: () => false
        }

        const promise = actions.sendMessage(
          { commit, rootState, dispatch, getters },
          { message, recipientId }
        )
        await expect(promise).resolves.toEqual(undefined)

        expect(commit.args).toEqual([
          ['pushMessage', { message: messageObject, userId }],
          [
            'updateMessage',
            {
              id: messageObject.id,
              status: TS.REGISTERED,
              partnerId: recipientId
            }
          ]
        ])
      })
    })

    /**
     * actions.resendMessage
     */
    describe('actions.resendMessage', () => {
      const userId = 'U111111'
      const recipientId = 'U222222'
      const messageId = 1
      const message = 'hello world'

      const messageObject = {
        id: messageId,
        message,
        status: TS.PENDING
      }
      const transactionId = 't1'

      it('should resend message successfully', async () => {
        // mock & replace resend dependencies
        chatModule.__Rewire__('queueMessage', () => {
          return Promise.resolve({ success: true, transactionId })
        })

        const commit = sinon.spy()
        const dispatch = sinon.spy()
        const mockGetters = {
          partnerMessageById: () => ({
            id: 1,
            recipientId,
            message: 'hello world',
            isReply: false
          })
        }

        const promise = actions.resendMessage(
          { state: { pendingMessages: {} }, commit, dispatch, getters: mockGetters },
          { recipientId, messageId }
        )
        await expect(promise).resolves.toEqual({ success: true, transactionId })

        expect(commit.args).toEqual([
          ['addPendingMessage', expect.objectContaining({ messageId, recipientId })],
          [
            'updateMessage',
            {
              id: messageId,
              status: TS.PENDING,
              partnerId: recipientId
            }
          ]
        ])
        expect(dispatch.args).toEqual([
          [
            'registerPendingMessage',
            {
              messageId,
              recipientId,
              transactionId
            }
          ]
        ])
      })

      it('resend should fail', async () => {
        // mock & replace resend dependencies
        chatModule.__Rewire__('queueMessage', () => {
          return Promise.reject(new Error('No connection'))
        })

        const commit = sinon.spy()
        const dispatch = sinon.spy()
        const mockGetters = {
          partnerMessageById: () => ({
            id: 1,
            recipientId,
            message: 'hello world',
            isReply: false
          })
        }

        const promise = actions.resendMessage(
          { state: { pendingMessages: {} }, commit, dispatch, getters: mockGetters },
          { recipientId, messageId }
        )
        await expect(promise).rejects.toEqual(new Error('No connection'))

        expect(commit.args).toEqual([
          ['addPendingMessage', expect.objectContaining({ messageId, recipientId })],
          [
            'updateMessage',
            {
              id: messageId,
              status: TS.PENDING,
              partnerId: recipientId
            }
          ]
        ])
        expect(dispatch.args).toEqual([
          [
            'rejectPendingMessage',
            {
              messageId,
              recipientId
            }
          ]
        ])
      })
    })

    /**
     * actions.sendAttachment
     */
    describe('actions.sendAttachment', () => {
      const userId = 'U111111'
      const recipientId = 'U222222'
      const files = [
        {
          cid: 'cid-1',
          encoded: {
            nonce: 'nonce-1',
            binary: 'encoded'
          },
          file: {
            cid: 'cid-1',
            isImage: false,
            name: 'report.pdf',
            size: 128,
            type: 'application/pdf'
          }
        }
      ]

      it('should register attachment message when upload and send succeed', async () => {
        const messageObject = {
          id: 'attachment-1',
          message: 'hello file',
          status: TS.PENDING,
          asset: { files: [] }
        }

        vi.spyOn(admApi, 'getPublicKey').mockResolvedValue('public-key')
        chatModule.__Rewire__('createAttachment', () => messageObject)
        chatModule.__Rewire__('queueMessage', () =>
          Promise.resolve({ success: true, transactionId: 'tx-attachment-1' })
        )

        const commit = sinon.spy()
        const dispatch = sinon.spy(async (type) => {
          if (type === 'uploadConsistently') {
            return {
              newCids: [['uploaded-cid-1', undefined]]
            }
          }

          throw new Error(`Unexpected dispatch: ${type}`)
        })

        await expect(
          actions.sendAttachment(
            {
              commit,
              dispatch,
              rootState: { address: userId },
              rootGetters: {
                'nodes/adm': [{ status: 'online' }]
              },
              getters: {
                isNoNodesDialogAllowed: () => false
              }
            },
            {
              files,
              message: 'hello file',
              recipientId
            }
          )
        ).resolves.toEqual({ success: true, transactionId: 'tx-attachment-1' })

        expect(commit.args[0]).toEqual(['pushMessage', { message: messageObject, userId }])
        expect(commit.args).toContainEqual([
          'updateMessage',
          expect.objectContaining({
            id: messageObject.id,
            partnerId: recipientId
          })
        ])
        expect(commit.args).toContainEqual([
          'updateMessage',
          {
            id: messageObject.id,
            realId: 'tx-attachment-1',
            status: TS.REGISTERED,
            partnerId: recipientId
          }
        ])
      })

      it('keeps attachment message pending without forcing snackbar when sending fails offline', async () => {
        const messageObject = {
          id: 'attachment-2',
          message: 'offline file',
          status: TS.PENDING,
          asset: { files: [] }
        }

        vi.spyOn(admApi, 'getPublicKey').mockResolvedValue('public-key')
        chatModule.__Rewire__('createAttachment', () => messageObject)
        chatModule.__Rewire__('queueMessage', () => Promise.reject(new AllNodesOfflineError('adm')))

        const commit = sinon.spy()
        const dispatch = sinon.spy(async (type) => {
          if (type === 'uploadConsistently') {
            return {
              newCids: [['uploaded-cid-2', undefined]]
            }
          }

          throw new Error(`Unexpected dispatch: ${type}`)
        })

        await expect(
          actions.sendAttachment(
            {
              commit,
              dispatch,
              rootState: { address: userId },
              rootGetters: {
                'nodes/adm': [{ status: 'online' }]
              },
              getters: {
                isNoNodesDialogAllowed: () => false
              }
            },
            {
              files,
              message: 'offline file',
              recipientId
            }
          )
        ).rejects.toEqual(new AllNodesOfflineError('adm'))

        expect(commit.args).toContainEqual([
          'addPendingMessage',
          expect.objectContaining({
            messageId: messageObject.id,
            recipientId,
            files
          })
        ])
        expect(commit.args).toContainEqual([
          'updateMessage',
          {
            id: messageObject.id,
            status: TS.PENDING,
            partnerId: recipientId
          }
        ])
        expect(
          dispatch.args.some(
            ([type, payload]) =>
              type === 'snackbar/show' && payload?.message === 'connection.offline'
          )
        ).toBe(false)
      })
    })

    /**
     * actions.resendAttachment
     */
    describe('actions.resendAttachment', () => {
      const recipientId = 'U222222'
      const messageId = 'attachment-1'
      const files = [
        {
          cid: 'cid-1',
          encoded: {
            nonce: 'nonce-1',
            binary: 'encoded'
          },
          file: {
            cid: 'cid-1',
            isImage: false,
            name: 'report.pdf',
            size: 128,
            type: 'application/pdf'
          }
        }
      ]

      it('should resend attachment successfully', async () => {
        chatModule.__Rewire__('queueMessage', () =>
          Promise.resolve({ success: true, transactionId: 'tx-attachment-2' })
        )

        const commit = sinon.spy()
        const dispatch = sinon.spy(async (type, payload) => {
          if (type === 'uploadConsistently') {
            return {
              newCids: [['uploaded-cid-3', undefined]]
            }
          }

          if (type === 'registerPendingMessage') {
            return
          }

          throw new Error(`Unexpected dispatch: ${type} ${JSON.stringify(payload)}`)
        })
        const getters = {
          partnerMessageById: () => ({
            id: messageId,
            message: 'hello file',
            recipientId,
            isReply: false,
            asset: {
              files: []
            }
          })
        }

        await expect(
          actions.resendAttachment(
            {
              state: { pendingMessages: {} },
              commit,
              dispatch,
              getters
            },
            {
              recipientId,
              messageId,
              files,
              cids: [['cid-1', undefined]]
            }
          )
        ).resolves.toEqual({ success: true, transactionId: 'tx-attachment-2' })

        expect(commit.args).toEqual([
          ['addPendingMessage', expect.objectContaining({ messageId, recipientId, files })],
          [
            'updateMessage',
            {
              id: messageId,
              status: TS.PENDING,
              partnerId: recipientId
            }
          ],
          [
            'updateMessage',
            expect.objectContaining({
              id: messageId,
              partnerId: recipientId
            })
          ],
          [
            'updatePendingMessage',
            {
              cids: [['uploaded-cid-3', undefined]],
              messageId
            }
          ]
        ])
        expect(dispatch.args).toContainEqual([
          'registerPendingMessage',
          {
            transactionId: 'tx-attachment-2',
            messageId,
            recipientId
          }
        ])
      })

      it('rejects pending attachment when resend fails with a non-offline error', async () => {
        chatModule.__Rewire__('queueMessage', () => Promise.reject(new Error('Upload rejected')))

        const commit = sinon.spy()
        const dispatch = sinon.spy(async (type) => {
          if (type === 'uploadConsistently') {
            return {
              newCids: [['uploaded-cid-4', undefined]]
            }
          }

          if (type === 'rejectPendingMessage') {
            return
          }

          throw new Error(`Unexpected dispatch: ${type}`)
        })
        const getters = {
          partnerMessageById: () => ({
            id: messageId,
            message: 'hello file',
            recipientId,
            isReply: false,
            asset: {
              files: []
            }
          })
        }

        await expect(
          actions.resendAttachment(
            {
              state: { pendingMessages: {} },
              commit,
              dispatch,
              getters
            },
            {
              recipientId,
              messageId,
              files,
              cids: [['cid-1', undefined]]
            }
          )
        ).rejects.toEqual(new Error('Upload rejected'))

        expect(dispatch.args).toContainEqual([
          'rejectPendingMessage',
          {
            messageId,
            recipientId
          }
        ])
      })
    })

    /**
     * actions.pushTransaction
     */
    describe('actions.pushTransaction', () => {
      it('should commit `pushMessage`', () => {
        const rootState = {
          address: 'U123456'
        }

        const payload = {
          transactionId: '1234567',
          recipientId: 'U654321',
          type: 'ETH',
          status: TS.PENDING,
          amount: 1,
          hash: '0x01234567890ABCDEF',
          comment: 'comment'
        }

        const commit = sinon.spy()

        actions.pushTransaction({ commit, rootState }, payload)

        const transactionObject = Object.assign({}, payload)
        transactionObject.id = payload.transactionId
        transactionObject.message = payload.comment
        transactionObject.senderId = 'U123456'
        transactionObject.isReply = false
        delete transactionObject.comment
        delete transactionObject.transactionId

        delete commit.args[0][1].message.timestamp // impossible to check since it generated
        expect(commit.args).toEqual([
          [
            'pushMessage',
            {
              message: transactionObject,
              userId: 'U123456'
            }
          ],
          [
            'updateScrollPosition',
            {
              contactId: 'U654321',
              scrollPosition: undefined
            }
          ]
        ])
      })
    })

    /**
     * actions.registerPendingMessage / actions.rejectPendingMessage
     */
    describe('actions.pending message status transitions', () => {
      it('should register pending message and remove it from retry queue', () => {
        const commit = sinon.spy()

        actions.registerPendingMessage(
          { commit },
          { messageId: '1', recipientId: 'U222222', transactionId: 'tx-1' }
        )

        expect(commit.args).toEqual([
          [
            'updateMessage',
            {
              id: '1',
              realId: 'tx-1',
              status: TS.REGISTERED,
              partnerId: 'U222222'
            }
          ],
          ['deletePendingMessage', '1']
        ])
      })

      it('should reject pending message and remove it from retry queue', () => {
        const commit = sinon.spy()

        actions.rejectPendingMessage({ commit }, { messageId: '1', recipientId: 'U222222' })

        expect(commit.args).toEqual([
          [
            'updateMessage',
            {
              id: '1',
              status: TS.REJECTED,
              partnerId: 'U222222'
            }
          ],
          ['deletePendingMessage', '1']
        ])
      })
    })

    /**
     * actions.reset
     */
    describe('actions.reset', () => {
      it('should commit `reset`', () => {
        const commit = sinon.spy()

        actions.reset.handler({ commit })

        expect(commit.args).toEqual([['reset']])
      })
    })
  })
})
