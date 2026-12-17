import { useState } from 'react'
import type { Detail } from './api'
import { deadline, period, venue } from './display'

function External({ url, text, primary }: { url: string | null, text: string, primary?: boolean }) {
  if (!url || !/^https?:\/\//i.test(url)) return null
  return <a className={primary ? 'primary' : undefined} href={url} target="_blank" rel="noreferrer noopener">
    {text} <span aria-hidden="true">↗</span>
  </a>
}

function Sections({ event }: { event: Detail }) {
  return <>
    <details open>
      <summary>Общее</summary>
      <div className="body">
        <dl>
          <dt>Организатор</dt><dd>{event.organizer || 'Не указан'}</dd>
          <dt>Проведение</dt><dd>{period(event)}</dd>
          <dt>Формат и место</dt><dd>{venue(event)}</dd>
          <dt>Регистрация</dt><dd>{deadline(event)}</dd>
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
        {event.stages.map((s, i) => <p key={i}><strong>{s.title}</strong> · {period(s)}</p>)}
      </div>
    </details>
    <details>
      <summary>Участие</summary>
      <div className="body">
        <p>Размер команды: {event.team_size || 'не указан'}. Условия уточняйте у организатора.</p>
        {event.registration_url
          ? <External url={event.registration_url} text="Регистрация у организатора" primary />
          : <p>Ссылка на регистрацию не указана.</p>}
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
    {example ? <p>Локальная демонстрация. Реальные действия команды доступны в Telegram.</p>
      : <Sections event={event} />}
  </>
}
