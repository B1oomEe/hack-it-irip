import { useEffect, useRef, useState } from 'react'
import { isHot, splitCountdown, timeLeft } from '../lib/deadline'

/** Цифры героя полосы «Дел»: крупнее шкалы типографики — это не текст, а секундомер.
 *  Срочные — `band-accent`: красный, читаемый на полосе в обеих схемах. */
const CLS = 'text-[50px] leading-[0.95] font-extrabold tracking-[-0.04em] whitespace-nowrap'

/** Отсчёт до `due` раз в секунду; для скринридера — «2 дня» / «5 ч» / «Срок истёк». */
export default function Countdown({
  due,
  onElapsed,
  className = '',
}: {
  due: string
  onElapsed?: () => void
  className?: string
}) {
  const [now, setNow] = useState(() => Date.now())
  const onElapsedRef = useRef(onElapsed)
  useEffect(() => {
    onElapsedRef.current = onElapsed
  })

  useEffect(() => {
    const dueMs = new Date(due).getTime()
    let fired = false
    let timer: ReturnType<typeof setTimeout>
    const tick = () => {
      const t = Date.now()
      setNow(t)
      if (dueMs <= t) {
        if (!fired) {
          fired = true
          onElapsedRef.current?.()
        }
        return
      }
      timer = setTimeout(tick, 1000 - (t % 1000))
    }
    timer = setTimeout(tick, 0)
    return () => clearTimeout(timer)
  }, [due])

  const remaining = new Date(due).getTime() - now
  const { days, hms } = splitCountdown(remaining)
  const hot = isHot(due, new Date(now))
  const minuteNow = new Date(Math.floor(now / 60_000) * 60_000)
  const sr = remaining > 0 ? timeLeft(due, minuteNow) : 'Срок истёк'

  return (
    <span className={`${hot ? 'text-band-accent' : ''} ${CLS} ${className}`.trim()}>
      {/* «2д 04:15:15»; меньше суток — «02:15:15», без «0д» (formatCountdown) */}
      <span data-num aria-hidden="true">
        {days > 0 && <>{days}д </>}
        <span>{hms}</span>
      </span>
      <span className="sr-only">{sr}</span>
    </span>
  )
}
