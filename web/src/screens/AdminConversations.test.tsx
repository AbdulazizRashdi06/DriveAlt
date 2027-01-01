import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, Route, Routes } from 'react-router'
import { api } from '../lib/api'
import { AdminConversations } from './AdminConversations'

const { me } = vi.hoisted(() => ({
  me: { id: 'reviewer', role: 'uploader', canReviewChats: true },
}))
vi.mock('../lib/app', () => ({ useApp: () => ({ me }) }))

const path = '/api/admin/conversations'
const today = '2030-03-02'
function chat(id: string, uniId: string, minute: number) {
  const at = `2030-03-01T21:0${minute}:00Z`
  return { id, uniId, firstAt: at, lastAt: at, messageCount: id === 'recent' ? 3 : 1, refusedCount: 0 }
}
const items = [chat('older', '99-0012', 1), chat('other', '99-0045', 2), chat('recent', '99-0012', 3)]
const deck = { ref: 'f:deck', kind: 'file', fileId: 'deck', fileTitle: 'Network slides', pageNumber: 2, courseName: 'Networks' }

function mount(allowed = true) {
  me.canReviewChats = allowed
  // UTC is still March 1. Muscat has already crossed midnight.
  vi.setSystemTime(new Date('2030-03-01T21:15:00Z'))
  const get = vi.spyOn(api, 'get').mockImplementation(async url => {
    const { pathname, searchParams } = new URL(url, 'https://example.test')
    if (pathname === path) return { items }
    const thread = items.find(t => pathname === `${path}/${t.id}`)!
    const page = Number(searchParams.get('page'))
    const msg = { role: 'user', createdAt: thread.firstAt, refused: false, results: [] }
    const messages = thread.id !== 'recent'
      ? [{ ...msg, id: thread.id, text: `Message in ${thread.id}` }]
      : page === 1 ? [
        { ...msg, id: 'm1', text: 'Find the slides' },
        { ...msg, id: 'm2', role: 'bot', text: 'Which course?', options: [{ label: 'Networks', count: 2 }] },
      ] : [{ ...msg, id: 'm3', role: 'bot', text: 'Here is the deck', results: [deck] }]
    return { id: thread.id, uniId: thread.uniId, page, hasMore: thread.id === 'recent' && page === 1, messages }
  })
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(<QueryClientProvider client={client}>
    <MemoryRouter initialEntries={['/admin/conversations']}><Routes>
      <Route path="/admin/conversations" element={<AdminConversations />} />
      <Route path="/admin" element={<p>Admin home</p>} />
    </Routes></MemoryRouter>
  </QueryClientProvider>)
  return get
}

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.useRealTimers() })

describe('Student conversations', () => {
  it('redirects an ordinary uploader before requesting any student data', async () => {
    const get = mount(false)
    expect(await screen.findByText('Admin home')).toBeTruthy()
    expect(get).not.toHaveBeenCalled()
  })

  it('groups by university ID and filters locally with or without a dash', async () => {
    const get = mount()
    await screen.findByRole('button', { name: /99-0012/ })
    const search = screen.getByRole('searchbox', { name: /search by university ID/i })
    for (const value of ['990012', '99-0012']) {
      fireEvent.change(search, { target: { value } })
      expect(screen.getAllByRole('button', { name: /99-0012/ })).toHaveLength(1)
      expect(screen.queryByRole('button', { name: /99-0045/ })).toBeNull()
    }
    expect(get.mock.calls.map(([url]) => url)).toEqual([`${path}?date=${today}`])
    fireEvent.click(screen.getByRole('button', { name: /all dates/i }))
    await waitFor(() => expect(get).toHaveBeenCalledWith(`${path}?date=all`))
  })

  it('opens the latest chat, appends the next page, and clears old messages when switching chats', async () => {
    const get = mount()
    fireEvent.click(await screen.findByRole('button', { name: /99-0012/ }))
    expect(await screen.findByText('Which course?')).toBeTruthy()
    expect(screen.getByText(/Networks/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Networks|send|delete/i })).toBeNull()
    expect(screen.queryByRole('textbox')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /load more messages/i }))
    expect(await screen.findByText('Here is the deck')).toBeTruthy()
    expect(screen.getByRole('link', { name: /Network slides/ }).getAttribute('href')).toBe('/files/deck?page=2')
    expect(get).toHaveBeenCalledWith(`${path}/recent?date=${today}&page=2`)
    expect(screen.getAllByText('Find the slides')).toHaveLength(1)
    expect(screen.queryByRole('button', { name: /load more messages/i })).toBeNull()
    fireEvent.change(screen.getByRole('combobox', { name: 'Conversation' }), { target: { value: 'older' } })
    expect(await screen.findByText('Message in older')).toBeTruthy()
    expect(screen.queryByText('Which course?')).toBeNull()
    expect(screen.queryByText('Here is the deck')).toBeNull()
  })

  it('never displays a transcript returned for a different student', async () => {
    const get = mount()
    const button = await screen.findByRole('button', { name: /99-0012/ })
    get.mockResolvedValueOnce({
      id: 'recent', uniId: '99-0045', page: 1, hasMore: false,
      messages: [{ id: 'x', role: 'user', text: 'Wrong transcript', results: [], createdAt: items[1].firstAt }],
    })
    fireEvent.click(button)
    expect(await screen.findByRole('alert')).toBeTruthy()
    expect(screen.queryByText('Wrong transcript')).toBeNull()
  })
})
