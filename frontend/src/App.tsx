import { isDemo } from './demo/session'
import { lazy, Suspense, useCallback, useSyncExternalStore } from 'react'
import { Route, Routes, useLocation, useNavigate } from 'react-router-dom'
import type { Location } from 'react-router-dom'
import ParticipationEdit from './pages/ParticipationEdit'
import TeamManage from './pages/TeamManage'
import Hackathon from './pages/Hackathon'
import MyActions from './pages/MyActions'
import Participation from './pages/Participation'
import Pool from './pages/Pool'
import Propose, { PROPOSE_BACKGROUND, ProposeSheet } from './pages/Propose'
import Showcase, { ShowcaseDetail } from './pages/Showcase'
import Team, { Teams } from './pages/Team'
import Sheet from './components/Sheet'
import TabBar from './components/TabBar'
import { AppTopBar, ScreenTitleProvider } from './components/chrome'
import { AuthGate, EmptyState, ListSkeleton, ToastProvider } from './components/feedback'
import { IconInfo } from './components/icons'
import { Button } from './components/ui'
import { motionStatus, onMotionStatus } from './lib/motionLoader'
import { useBackButton, useSchemeChrome } from './lib/telegram'

// Админка (колода ревью, досье, таймлайн) нужна одному суперадмину — отдельным чанком.
const Admin = lazy(() => import('./pages/Admin'))

const NOT_FOUND_TITLE = 'Такой страницы нет'
const NOT_FOUND_TEXT = 'Ссылка устарела или в ней опечатка.'
const NOT_FOUND_HOME = 'На главную'

/** Неизвестный маршрут: что случилось и куда идти; «Назад» Telegram — тоже на главную. */
function NotFound() {
  useBackButton('/')
  return (
    <section>
      <EmptyState
        heading="h1"
        icon={<IconInfo />}
        title={NOT_FOUND_TITLE}
        text={NOT_FOUND_TEXT}
        action={{ label: NOT_FOUND_HOME, to: '/' }}
      />
    </section>
  )
}

/** Хак поверх Пула: закрыть — шаг назад по истории, Пул под шторкой не размонтируется. */
function HackathonSheet() {
  const navigate = useNavigate()
  const close = useCallback(() => navigate(-1), [navigate])
  return (
    <Sheet label="Хакатон" onClose={close}>
      {isDemo && <Button variant="tertiary" onClick={close}>Назад</Button>}
      <Hackathon inSheet />
    </Sheet>
  )
}

export default function App() {
  useSchemeChrome()
  const location = useLocation()
  // без фич motion шторка не въедет (и невидимый фон съест нажатия) — тогда хак на весь экран
  const motion = useSyncExternalStore(onMotionStatus, motionStatus)
  // ссылка из Пула кладёт в state экран под шторкой; прямой заход его не несёт — хак на весь экран,
  // а «Новый хак» — всё равно шторкой над Пулом
  const carried = (location.state as { background?: Location } | null)?.background
  const bg =
    motion === 'failed' || (isDemo && location.pathname === '/propose') ? undefined : (carried ?? (location.pathname === '/propose' ? PROPOSE_BACKGROUND : undefined))
  return (
    <ScreenTitleProvider>
      {/* один тост на всё приложение: над таббаром и шторками */}
      <ToastProvider>
        <AppTopBar />
        <div
          className="mx-auto max-w-2xl p-4"
          style={{ paddingTop: 'calc(1rem + var(--app-top))', paddingBottom: 'calc(var(--app-bottom) + 88px)' }}
        >
          {/* 401 и «нет в вайтлисте» — экран гейта вместо роутов и таббара */}
          <AuthGate>
            <Routes location={bg ?? location}>
              <Route path="/" element={<Pool />} />
              <Route path="/hackathons/:id" element={<Hackathon />} />
              {/* сюда — только без фич motion: иначе «Новый хак» — шторка над Пулом */}
              {!isDemo && <Route path="/propose" element={<Propose />} />}
              <Route path="/teams" element={<Teams />} />
              <Route path="/teams/:id" element={<Team />} />
              <Route path="/teams/:id/manage" element={<TeamManage />} />
              <Route path="/p/:id" element={<Participation />} />
              <Route path="/p/:id/manage" element={<ParticipationEdit />} />
              <Route path="/my" element={<MyActions />} />
              <Route path="/showcase" element={<Showcase />} />
              <Route path="/showcase/teams/:id" element={<ShowcaseDetail kind="teams" />} />
              <Route path="/showcase/users/:id" element={<ShowcaseDetail kind="users" />} />
              {!isDemo && <Route
                path="/admin"
                element={
                  <Suspense fallback={<ListSkeleton />}>
                    <Admin />
                  </Suspense>
                }
              />}
              <Route path="*" element={<NotFound />} />
            </Routes>
            {bg && (
              <Routes>
                <Route path="/hackathons/:id" element={<HackathonSheet />} />
                {!isDemo && <Route path="/propose" element={<ProposeSheet />} />}
              </Routes>
            )}
            <TabBar />
          </AuthGate>
        </div>
      </ToastProvider>
    </ScreenTitleProvider>
  )
}
