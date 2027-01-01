import { useEffect, useMemo, useState } from 'react'
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, Navigate } from 'react-router'
import { api, ApiError, count, type ChatMessage } from '../lib/api'
import { useApp } from '../lib/app'
import { IconBack, IconChat, IconExternal, IconLock, IconRefresh, IconRight, IconSearch } from '../ui/Icons'
import { originalHref, resultLabel, shareHref } from '../ui/Viewer'
import './AdminConversations.css'

interface Summary {
  id: string
  uniId: string
  firstAt: string
  lastAt: string
  messageCount: number
  refusedCount: number
}
interface TranscriptPage { id: string; uniId: string; page: number; hasMore: boolean; messages: ChatMessage[] }

const timeZone = 'Asia/Muscat'
const isoDay = new Intl.DateTimeFormat('sv-SE', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' })
const shortDay = new Intl.DateTimeFormat('en-GB', { timeZone, day: 'numeric', month: 'short', year: 'numeric' })
const clock = new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit' })
const endpoint = '/api/admin/conversations'
const privateQuery = { gcTime: 0, retry: false, refetchOnWindowFocus: true } as const

function timestamp(iso: string, withDate: boolean) {
  const time = new Date(iso)
  return withDate ? `${shortDay.format(time)} · ${clock.format(time)}` : clock.format(time)
}

function groupByStudent(items: Summary[]) {
  const groups = new Map<string, Summary[]>()
  for (const item of [...items].sort((a, b) => Date.parse(b.lastAt) - Date.parse(a.lastAt))) {
    const group = groups.get(item.uniId)
    if (group) group.push(item)
    else groups.set(item.uniId, [item])
  }
  return groups
}

export function AdminConversations() {
  const { me } = useApp()
  if (me?.role !== 'uploader' || !me.canReviewChats) return <Navigate to="/admin" replace />
  return <ConversationBrowser key={me.id} reviewer={me.id} />
}

function ConversationBrowser({ reviewer }: { reviewer: string }) {
  const qc = useQueryClient()
  const [today, setToday] = useState(() => isoDay.format(new Date()))
  const [period, setPeriod] = useState('today')
  const [search, setSearch] = useState('')
  const [selected, setSelected] = useState<string | null>(null)
  const date = period === 'today' ? today : period
  useEffect(() => {
    const timer = window.setInterval(() => setToday(isoDay.format(new Date())), 30_000)
    return () => window.clearInterval(timer)
  }, [])

  const index = useQuery({
    ...privateQuery,
    queryKey: ['admin-conversations', reviewer, date],
    queryFn: () => api.get<{ items: Summary[] }>(`${endpoint}?date=${date}`),
  })
  const groups = useMemo(() => groupByStudent(index.data?.items ?? []), [index.data])
  const needle = search.trim().replace(/[\s–-]/g, '')
  const students = [...groups].filter(([id]) => id.replace('-', '').includes(needle))
  const chats = selected && !index.isError ? groups.get(selected) : undefined

  function selectDate(value: string) {
    setPeriod(value === today || !value ? 'today' : value)
    setSelected(null)
  }

  return <main className="page-main review">
    <div className="review-heading">
      <div>
        <Link to="/admin" className="review-back"><IconBack size={16} /> People &amp; reports</Link>
        <h1 className="disp">Student conversations</h1>
      </div>
      <div className="review-tools">
        <div className="segs" role="group" aria-label="Date range">
          {(['today', 'all'] as const).map(key => <button key={key} type="button" className={`seg ${period === key ? 'on' : ''}`}
            aria-pressed={period === key} onClick={() => selectDate(key)}>{key === 'today' ? 'Today' : 'All dates'}</button>)}
        </div>
        <input className="review-date" type="date" max={today} aria-label="Conversation date in Muscat"
          value={date === 'all' ? '' : date} onChange={event => selectDate(event.target.value)} />
        <button className="candy c-cream sm rnd" type="button" aria-label="Refresh conversations" title="Refresh conversations"
          disabled={index.isFetching} onClick={() => void qc.invalidateQueries({ queryKey: ['admin-conversations', reviewer, date] })}>
          <IconRefresh />
        </button>
      </div>
    </div>
    <div className="review-info">
      <span role="status">
        {index.isPending ? 'Loading conversations…' : !index.isError && index.data &&
          `${count(groups.size, 'student')} · ${count(index.data.items.length, 'chat')} · ${count(index.data.items.reduce((sum, item) => sum + item.messageCount, 0), 'message')}`}
      </span>
      <span><IconLock size={15} /> Read only · Muscat time</span>
    </div>
    {index.isError ? <LoadError error={index.error} retry={() => void index.refetch()} /> :
      index.isPending ? <div className="skeleton review-loading" /> :
      !groups.size ? <div className="empty"><IconChat size={40} />{date === 'all' ? 'No saved student chats.' : 'No student messages on this date.'}</div> :
      <div className={`review-panes ${chats ? 'is-open' : ''}`}>
        <aside className="review-sidebar" aria-label="Students">
          <label className="review-search">
            <IconSearch />
            <input type="search" placeholder="Search university ID" aria-label="Search by university ID" autoComplete="off"
              value={search} onChange={event => { setSearch(event.target.value); setSelected(null) }} />
          </label>
          <div className="review-students">
            {students.length === 0 && <p role="status">No matching university ID.</p>}
            {students.map(([id, group]) => <button type="button" key={id} aria-pressed={selected === id} onClick={() => setSelected(id)}>
              <span>
                <strong>{id}</strong>
                <small>{count(group.length, 'chat')} · {count(group.reduce((sum, item) => sum + item.messageCount, 0), 'message')}</small>
              </span>
              <time dateTime={group[0].lastAt}>{timestamp(group[0].lastAt, date === 'all')}</time>
              <IconRight size={15} />
            </button>)}
          </div>
        </aside>
        {chats ? <StudentChats key={date + chats[0].uniId} chats={chats} date={date} reviewer={reviewer} onClose={() => setSelected(null)} /> :
          <div className="review-prompt empty">
            <IconChat size={44} />
            <h2 className="disp">Choose a university ID</h2>
            <span>Select a student to read their saved chats.</span>
          </div>}
      </div>}
  </main>
}

function StudentChats({ chats, date, reviewer, onClose }: { chats: Summary[]; date: string; reviewer: string; onClose: () => void }) {
  const [id, setId] = useState(chats[0].id)
  const current = chats.find(chat => chat.id === id) ?? chats[0]
  return <section className="review-reader" aria-label="Student chats">
    <header>
      <button type="button" className="candy c-cream sm rnd" onClick={onClose} aria-label="Back to students"><IconBack /></button>
      <div>
        <h2 className="disp">{current.uniId}</h2>
        <small>{count(current.messageCount, 'message')}{current.refusedCount > 0 && ` · ${count(current.refusedCount, 'refusal')}`}</small>
      </div>
      {chats.length > 1 && <select className="sel" aria-label="Conversation" value={current.id} onChange={event => setId(event.target.value)}>
        {chats.map((chat, i) => <option key={chat.id} value={chat.id}>Chat {chats.length - i} · {timestamp(chat.firstAt, date === 'all')}</option>)}
      </select>}
    </header>
    <Transcript key={current.id} chat={current} date={date} reviewer={reviewer} />
  </section>
}

function Transcript({ chat, date, reviewer }: { chat: Summary; date: string; reviewer: string }) {
  const history = useInfiniteQuery({
    ...privateQuery,
    queryKey: ['admin-conversations', reviewer, date, chat.id, chat.uniId],
    initialPageParam: 1,
    queryFn: ({ pageParam }) => api.get<TranscriptPage>(`${endpoint}/${chat.id}?date=${date}&page=${pageParam}`),
    getNextPageParam: last => last.hasMore ? last.page + 1 : undefined,
  })
  if (history.isError) return <LoadError error={history.error} retry={() => void history.refetch()} />
  if (history.isPending) return <p role="status">Loading messages…</p>
  if (history.data.pages.some(page => page.id !== chat.id || page.uniId !== chat.uniId)) {
    return <p role="alert">The conversation has changed. Refresh the student list.</p>
  }
  return <div className="review-log" role="region" aria-label="Messages" tabIndex={0}>
    {history.data.pages.flatMap(page => page.messages).map(m =>
      <Message key={m.id} message={m} uniId={chat.uniId} showDate={date === 'all'} />)}
    {history.hasNextPage && <button type="button" className="candy c-cream sm" disabled={history.isFetching}
      onClick={() => void history.fetchNextPage()}>{history.isFetchingNextPage ? 'Loading…' : 'Load more messages'}</button>}
  </div>
}

function Message({ message: m, uniId, showDate }: { message: ChatMessage; uniId: string; showDate: boolean }) {
  return <article className={`review-message ${m.role === 'user' ? 'from-student' : ''}`}>
    <div className="review-byline">
      <strong>{m.role === 'user' ? uniId : 'DriveAlt'}</strong>
      <time dateTime={m.createdAt}>{timestamp(m.createdAt, showDate)}</time>
      {m.refused && <span>Refused</span>}
    </div>
    <p dir="auto">{m.text}</p>
    {m.options?.map((choice, i) => <span className="review-option" key={i}>
      {choice.label}{choice.count !== null && ` · ${choice.count} found`}
    </span>)}
    {m.results.map(card => <Link key={card.ref} target="_blank" rel="noreferrer" className="review-source"
      to={card.kind === 'file' ? originalHref(card) : shareHref(card)}>
      <IconExternal size={16} /><span>{card.fileTitle} · {resultLabel(card)}</span>
    </Link>)}
    {!!m.moreCount && <small>{m.moreCount} more available</small>}
  </article>
}

function LoadError({ error, retry }: { error: Error; retry: () => void }) {
  const status = error instanceof ApiError ? error.status : undefined
  if (status === 403) return <p className="err" role="alert">You don’t have access to student conversations.</p>
  if (status === 404) return <p className="err" role="alert">This chat is no longer available. Refresh the student list.</p>
  return <div className="err" role="alert">Couldn’t load conversations. <button className="candy c-white sm" type="button" onClick={retry}>Try again</button></div>
}
