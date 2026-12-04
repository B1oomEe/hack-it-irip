import { m, useReducedMotion } from 'motion/react'
import { useEffect } from 'react'
import type { MouseEvent } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { readSaCache, useMe } from '../lib/api'
import { haptic } from '../lib/haptics'
import { activeTab, rememberRoot } from '../lib/tabs'
import { IconAdmin, IconPool, IconShowcase, IconTasks, IconTeams } from './icons'

const spring = { type: 'spring', stiffness: 600, damping: 22 } as const
const MotionLink = m.create(Link)

const TABS = [
  { to: '/', label: 'Пул', Icon: IconPool },
  { to: '/teams', label: 'Команды', Icon: IconTeams },
  { to: '/my', label: 'Дела', Icon: IconTasks },
  { to: '/showcase', label: 'Витрина', Icon: IconShowcase },
]
const ADMIN = { to: '/admin', label: 'Админка', Icon: IconAdmin }

export default function TabBar() {
  const me = useMe()
  const reduced = useReducedMotion()
  const { pathname } = useLocation()
  // запоминаем корень после отрисовки: на детальном экране подсветится вкладка, откуда пришли
  useEffect(() => rememberRoot(pathname), [pathname])
  const active = activeTab(pathname)
  // до ответа /me — по прошлому ответу, чтобы вкладка «Админка» не появлялась рывком
  const sa = me.data ? me.data.is_superadmin : readSaCache()
  const tabs = sa ? [...TABS, ADMIN] : TABS

  const onTap = (to: string) => (e: MouseEvent) => {
    haptic.tap()
    // активная на корне — наверх; на детальном экране ссылка сама ведёт к корню
    if (to === active && pathname === to) {
      e.preventDefault()
      window.scrollTo({ top: 0, behavior: reduced ? 'auto' : 'smooth' })
    }
  }

  return (
    <nav
      aria-label="Разделы"
      className="fixed inset-x-0 bottom-0 z-10 border-t border-rule bg-bg"
      style={{ paddingBottom: 'max(12px, var(--app-bottom))' }}
    >
      <div className="mx-auto flex max-w-2xl">
        {tabs.map(({ to, label, Icon }) => {
          const isActive = to === active
          return (
            <MotionLink
              key={to}
              to={to}
              aria-current={isActive ? 'page' : undefined}
              onClick={onTap(to)}
              whileTap={reduced ? undefined : { scale: 0.96 }}
              transition={spring}
              className={`flex min-h-14 flex-1 flex-col items-center justify-center gap-0.5 rounded-(--radius-inner) pt-2 pb-1 text-sm ${
                isActive ? 'font-bold text-ink' : 'font-medium text-muted'
              }`}
            >
              <Icon width={24} height={24} />
              {label}
            </MotionLink>
          )
        })}
      </div>
    </nav>
  )
}
