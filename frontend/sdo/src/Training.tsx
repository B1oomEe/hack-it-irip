import { useState } from 'react'

type Version = 'a' | 'b' | null
interface Example {
  captain: boolean
  subscribe: boolean
  lesson: 'map' | 'timetable'
  slides: { map: Version, timetable: Version }
  confirmed: boolean
}

const initial: Example = {
  captain: false, subscribe: false, lesson: 'timetable',
  slides: { map: null, timetable: null }, confirmed: false,
}

function load(key: string): Example {
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? 'null')
    const version = (v: unknown) => v === 'a' || v === 'b' || v === null
    if (saved && ['map', 'timetable'].includes(saved.lesson) && version(saved.slides.map)
      && version(saved.slides.timetable)) return saved
  } catch { /* Повреждённые или недоступные локальные данные не блокируют просмотр. */ }
  return initial
}

export function Training({ id }: { id: number }) {
  return <Lesson key={id} storageKey={`sdo:example:v1:${id}`} />
}

function Lesson({ storageKey }: { storageKey: string }) {
  const [state, setState] = useState(() => load(storageKey))
  const [temporary, setTemporary] = useState(false)
  const { captain, subscribe, lesson, slides } = state
  const version = slides[lesson]
  const confirmed = version && state.confirmed

  function update(patch: Partial<Example>) {
    const next = { ...state, ...patch }
    setState(next)
    try {
      if (patch === initial) localStorage.removeItem(storageKey)
      else localStorage.setItem(storageKey, JSON.stringify(next))
    } catch { setTemporary(true) }
  }

  function changeVersion() {
    update({ slides: { ...slides, [lesson]: version === 'a' ? 'b' : 'a' }, confirmed: false })
  }

  return <section className="training" aria-label="Учебный пример">
    <h2>Команда «Спектр»</h2>
    <p>Локальный пример на вымышленных данных. Ничего не отправляется организатору.
      Реальные действия команды доступны в Telegram.</p>
    {temporary && <p role="alert">Хранилище недоступно. Изменения не сохранятся после перезагрузки.</p>}
    <div className="choices">
      <label>Роль
        <select value={captain ? 'captain' : 'member'} onChange={e => update({ captain: e.target.value === 'captain' })}>
          <option value="member">Участник</option><option value="captain">Капитан</option>
        </select>
      </label>
      <label>Учебный кейс
        <select value={lesson} onChange={e => update({ lesson: e.target.value === 'map' ? 'map' : 'timetable', confirmed: false })}>
          <option value="timetable">Расписание занятий</option><option value="map">Карта кампуса</option>
        </select>
      </label>
      <span>Срок примера: 18 апреля 2031, 18:00 МСК</span>
    </div>
    <ul className="materials">
      <li><div><h3>Прототип</h3>Аня · капитан</div>
        <a href="/sdo/examples/prototype.txt" target="_blank" rel="noreferrer">Открыть прототип</a>
      </li>
      <li><div><h3>Презентация</h3>Илья · участник</div>
        {version ? <a href={`/sdo/examples/slides-${version}.txt`} target="_blank" rel="noreferrer">
          Версия {version === 'a' ? 'А' : 'Б'}</a> : <span>Нет ссылки</span>}
        {!captain && <button onClick={changeVersion}>{version ? 'Заменить ссылку' : 'Добавить ссылку'}</button>}
      </li>
    </ul>
    <p role="status">Ссылки: <strong>{version ? '2/2' : '1/2'}</strong> · {confirmed ? 'Капитан подтвердил готовность' : 'Не подтверждено'}</p>
    {captain && !confirmed && <button className="primary" disabled={!version}
      onClick={() => update({ confirmed: true })}>Подтвердить готовность</button>}
    <div className="training-footer">
      <div>
        <label><input type="checkbox" checked={subscribe} onChange={e => update({ subscribe: e.target.checked })} />
          Подписка на анонсы (имитация)</label>
        <div>Уведомления не отправляются</div>
      </div>
      <button onClick={() => update(initial)}>Сбросить пример</button>
    </div>
  </section>
}
