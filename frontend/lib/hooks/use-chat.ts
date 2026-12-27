'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { getChatHistory } from '@/lib/api/chat'
import type { ChatMessageDto } from '@/lib/api/types'
import { ApiError } from '@/lib/api/client'
import { subscribeMatchFeed } from '@/lib/realtime/match-feed'
import { latestChatCursor, mergeChatMessages } from '@/lib/realtime/chat-state'

const PAGE_SIZE = 50
export function useChat(matchKey: string, userId: string | null) {
  const [messages, setMessages] = useState<ChatMessageDto[]>([])
  const [loading, setLoading] = useState(true)
  const [loadingOlder, setLoadingOlder] = useState(false)
  const [hasOlder, setHasOlder] = useState(false)
  const [connection, setConnection] = useState<'connecting' | 'live' | 'reconnecting' | 'disconnected' | 'offline'>('connecting')
  const [error, setError] = useState<string | null>(null)
  const messagesRef = useRef<ChatMessageDto[]>([])
  const loadedRef = useRef(false)
  const bufferRef = useRef<Map<string, ChatMessageDto>>(new Map())
  const recoveryRef = useRef(false)
  const epochRef = useRef(0)

  const publishMessages = useCallback((incoming: ChatMessageDto[]) => {
    const merged = mergeChatMessages(messagesRef.current, incoming)
    messagesRef.current = merged
    setMessages(merged)
  }, [])

  const recover = useCallback(async () => {
    if (!loadedRef.current || recoveryRef.current) return
    recoveryRef.current = true
    const epoch = epochRef.current
    try {
      let cursor = latestChatCursor(messagesRef.current)
      for (let page = 0; page < 4; page++) {
        const response = await getChatHistory(matchKey, cursor ? { after: cursor, limit: PAGE_SIZE } : { limit: PAGE_SIZE })
        if (epoch !== epochRef.current) return
        if (response.messages.length) publishMessages(response.messages)
        if (response.pagination.direction !== 'after' || !response.pagination.hasMore || !response.pagination.nextCursor) break
        cursor = response.pagination.nextCursor
      }
      setError(null)
    } catch (cause) {
      if (epoch !== epochRef.current) return
      setError(cause instanceof Error ? cause.message : 'Could not recover chat messages.')
    } finally { recoveryRef.current = false }
  }, [matchKey, publishMessages])

  useEffect(() => {
    const epoch = ++epochRef.current
    const controller = new AbortController()
    loadedRef.current = false
    bufferRef.current.clear()
    recoveryRef.current = false
    messagesRef.current = []
    setMessages([]); setLoading(true); setLoadingOlder(false); setHasOlder(false); setError(null); setConnection('connecting')
    const unsubscribe = subscribeMatchFeed(matchKey, 0, (event) => {
      if (event.type === 'state') {
        setConnection(event.state)
        if (event.state === 'live') void recover()
        return
      }
      if (event.type !== 'chat' || event.matchId !== matchKey) return
      if (!loadedRef.current) {
        bufferRef.current.set(event.message.id, event.message)
        if (bufferRef.current.size > 200) bufferRef.current.delete(bufferRef.current.keys().next().value as string)
      } else publishMessages([event.message])
    })

    void getChatHistory(matchKey, { limit: PAGE_SIZE }, controller.signal).then((response) => {
      if (epoch !== epochRef.current) return
      publishMessages([...response.messages, ...bufferRef.current.values()])
      bufferRef.current.clear()
      setHasOlder(response.pagination.hasMore)
      loadedRef.current = true
      setLoading(false)
      void recover()
    }).catch((cause: unknown) => {
      if (epoch !== epochRef.current || (cause instanceof DOMException && cause.name === 'AbortError')) return
      loadedRef.current = true
      setLoading(false)
      setError(cause instanceof Error ? cause.message : 'Could not load chat history.')
    })
    return () => { controller.abort(); unsubscribe(); if (epochRef.current === epoch) epochRef.current++ }
  }, [matchKey, userId, publishMessages, recover])

  const loadOlder = useCallback(async () => {
    const oldest = messagesRef.current[0]
    if (!oldest || !hasOlder || loadingOlder) return
    setLoadingOlder(true)
    try {
      const response = await getChatHistory(matchKey, { before: oldest.sequence, limit: PAGE_SIZE })
      publishMessages(response.messages)
      setHasOlder(response.pagination.hasMore)
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not load older messages.') }
    finally { setLoadingOlder(false) }
  }, [hasOlder, loadingOlder, matchKey, publishMessages])

  const addAuthoritative = useCallback((message: ChatMessageDto) => publishMessages([message]), [publishMessages])
  return { messages, loading, loadingOlder, hasOlder, loadOlder, connection, error, addAuthoritative, refresh: recover }
}
