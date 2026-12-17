import { useState } from 'react'
import { cardUrl, catalog, get } from './api'
import { Header } from './Header'

export function Docs() {
  const [pending, setPending] = useState(false)
  const [result, setResult] = useState('')
  async function send(url: string) {
    setPending(true)
    setResult(`GET ${url}\nЗагрузка…`)
    try {
      const response = await get(url)
      setResult(`GET ${url}\nHTTP ${response.status}\n\n${JSON.stringify(await response.json(), null, 2)}`)
    } catch {
      setResult(`GET ${url}\nНе удалось получить JSON. Повторите запрос.`)
    } finally {
      setPending(false)
    }
  }
  return <>
    <Header docs />
    <main className="docs">
      <h1>API хакатонов</h1>
      <p>Два запроса к публичному каталогу ХАК ИТ. Только чтение, без авторизации.</p>
      <a href="/sdo/docs/openapi.yaml" download>Скачать OpenAPI 3.1</a>
      <h2>Список</h2>
      <code>GET {catalog}</code>
      <p>Поиск по названию или организатору. Первые 20 анонсов по сроку регистрации.</p>
      <form className="filters" onSubmit={e => {
        e.preventDefault()
        const q = String(new FormData(e.currentTarget).get('q')).trim()
        send(q ? `${catalog}?${new URLSearchParams({ q })}` : catalog)
      }}>
        <input name="q" maxLength={120} placeholder="Поиск" aria-label="Поиск" />
        <button className="primary" disabled={pending}>Получить список</button>
      </form>
      <h2>Карточка</h2>
      <code>GET {catalog}/{'{id}'}</code>
      <p>Возьмите поле id из списка. 404 — хакатон недоступен, 422 — проверьте параметры.</p>
      <form className="filters" onSubmit={e => {
        e.preventDefault()
        const id = String(new FormData(e.currentTarget).get('id'))
        if (/^\d+$/.test(id)) send(cardUrl(id))
      }}>
        <input name="id" inputMode="numeric" required pattern="[0-9]+" maxLength={10} placeholder="ID хакатона" aria-label="ID хакатона" />
        <button className="primary" disabled={pending}>Получить карточку</button>
      </form>
      <h2>Ответ сервера</h2>
      <pre aria-live="polite">{result || 'Выполните один из запросов выше.'}</pre>
    </main>
  </>
}
