import { useState } from 'react'
import { Button, buttonClass } from '../components/ui'

const examples = [
  { slug: 'prototype', title: 'Прототип', text: 'Вход в парк → пешеходный переход → лифт у метро. 680 метров без ступенек, 12 минут в пути.' },
  { slug: 'slides-a', title: 'Слайды А', text: 'Первая версия. Находим путь до метро без лестниц. В карточке маршрута показываем расстояние и время в пути.' },
  { slug: 'slides-b', title: 'Слайды Б', text: 'Вторая версия. Добавили данные о пандусах и работающих лифтах. Если лифт закрыт, маршрут перестраивается.' },
]

export function ExamplePage({ slug }: { slug: string }) {
  const item = examples.find((s) => s.slug === slug)
  return (
    <main className="mx-auto grid min-h-dvh max-w-lg content-center gap-5 p-6">
      <p className="m-0 text-subhead text-muted">ХАК ИТ · Учебный материал</p>
      <h1 className="m-0 text-display">{item?.title ?? 'Материал не найден'}</h1>
      {item && <section className="rounded-(--radius-card) bg-surface p-5">
        <h2 className="m-0 text-title-2">Маршрут без барьеров</h2>
        <p className="mb-0 text-body text-ink-2">{item.text}</p>
      </section>}
      <a className={`${buttonClass('secondary')} no-underline`} href="/demo/">Вернуться в демо</a>
    </main>
  )
}

/** Не полагаемся на разрешения буфера обмена: адрес сразу появляется и в поле. */
export function ExampleLinks({ onPick }: { onPick: (url: string) => void }) {
  const [status, setStatus] = useState('')
  async function pick(slug: string) {
    const url = `${window.location.origin}/demo/examples/${slug}`
    onPick(url)
    try {
      await navigator.clipboard.writeText(url)
      setStatus('Адрес вставлен и скопирован')
    } catch { setStatus('Адрес вставлен. Его можно скопировать из поля.') }
  }
  return (
    <div className="mt-4">
      <p className="mb-2 text-footnote text-muted">Вставить учебную ссылку и скопировать</p>
      <div className="flex flex-wrap gap-x-1 gap-y-3">
        {examples.map(({ slug, title }) => <Button key={slug} variant="secondary" size="sm" onClick={() => void pick(slug)}>{title}</Button>)}
      </div>
      <p role="status" className="mb-0 text-footnote text-ink-2">{status}</p>
    </div>
  )
}
