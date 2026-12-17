import { useState } from 'react'
import { Training } from './Training'
import type { Detail } from './api'
import { deadline, period, stagePeriod, venue } from './display'

function External({ url, text, fallback }: { url: string | null, text: string, fallback?: string }) {
  if (!url || !/^https?:\/\//i.test(url)) return fallback ?? null
  return <a href={url} target="_blank" rel="noreferrer noopener">
    {text} <span aria-hidden="true">↗</span>
  </a>
}

function Sections({ event }: { event: Detail }) {
  const due = deadline(event.registration_deadline)
  return <>
    <details open>
      <summary>Общее</summary>
      <div className="body">
        <dl>
          <dt>Организатор</dt><dd>{event.organizer || 'Не указан'}</dd>
          <dt>Проведение</dt><dd>{period(event)}</dd>
          <dt>Формат и место</dt><dd>{venue(event)}</dd>
          <dt>Регистрация</dt>
          <dd>
            <div>{due ? `до ${due}` : 'Срок регистрации не указан'}</div>
            <External url={event.registration_url} text="Регистрация у организатора"
              fallback="Ссылка на регистрацию не указана" />
          </dd>
          {event.prize && <><dt>Призы</dt><dd>{event.prize}</dd></>}
        </dl>
        {event.description && <p>{event.description}</p>}
        <External url={event.website} text="Сайт хакатона" />
      </div>
    </details>
    <details>
      <summary>Кейсы</summary>
      <div className="body">
        {!event.cases.length && <p>Кейсы не опубликованы</p>}
        {event.cases.map((c, i) => <section key={i}>
          <h3>{c.title}</h3>
          {c.track && <p>Трек: {c.track}</p>}
          {c.description && <p>{c.description}</p>}
          {c.prize && <p>Приз: {c.prize}</p>}
        </section>)}
      </div>
    </details>
    <details>
      <summary>Этапы</summary>
      <div className="body">
        {!event.stages.length && <p>Этапы не опубликованы</p>}
        {event.stages.map((s, i) => <p key={i}><strong>{s.title}</strong> · {stagePeriod(s, due)}</p>)}
      </div>
    </details>
    <details>
      <summary>Участие</summary>
      <div className="body">
        <p>Размер команды: {event.team_size || 'не указан'}. Условия уточняйте у организатора.</p>
      </div>
    </details>
  </>
}

export function Event({ event }: { event: Detail }) {
  const [example, setExample] = useState(false)
  return <>
    <h1>{event.title}</h1>
    <nav className="tabs" aria-label="Карточка">
      <button aria-pressed={!example} onClick={() => setExample(false)}>Хакатон</button>
      <button aria-pressed={example} onClick={() => setExample(true)}>Учебный пример</button>
    </nav>
    {example ? <Training id={event.id} />
      : <Sections event={event} />}
  </>
}
