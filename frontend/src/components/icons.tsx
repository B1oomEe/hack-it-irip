import type { ReactNode, SVGProps } from 'react'

/** `box` — сторона viewBox: 24 (по умолчанию) или 16 для мелких знаков (шеврон, ↗). */
function svg(children: ReactNode, box = 24, extra: SVGProps<SVGSVGElement> = {}) {
  return (props: SVGProps<SVGSVGElement>) => (
    <svg
      width={box}
      height={box}
      viewBox={`0 0 ${box} ${box}`}
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...extra}
      {...props}
    >
      {children}
    </svg>
  )
}

export const IconCheck = svg(<><path d="M5 12.5l4.5 4.5L19 7.5" /></>)
export const IconMoon = svg(<><path d="M20 14.5A8 8 0 019.5 4 8 8 0 1020 14.5z" /></>)
export const IconPool = svg(<><rect x="4" y="4" width="6.5" height="6.5" rx="1.5" /><rect x="13.5" y="4" width="6.5" height="6.5" rx="1.5" /><rect x="4" y="13.5" width="6.5" height="6.5" rx="1.5" /><rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1.5" /></>)
export const IconTeams = svg(<><circle cx="9" cy="8.5" r="3.2" /><path d="M3 19c0-3.3 2.7-5.5 6-5.5s6 2.2 6 5.5" /><circle cx="17" cy="9.5" r="2.4" /><path d="M17 14c2.4 0 4 1.6 4 4" /></>)
export const IconTasks = svg(<><path d="M9 6h11M9 12h11M9 18h11" /><path d="M3.5 6l1.3 1.3L7 5M3.5 12l1.3 1.3L7 11M3.5 18l1.3 1.3L7 17" /></>)
export const IconShowcase = svg(<><path d="M8 4h8v5a4 4 0 01-8 0V4z" /><path d="M8 6H4.5v1.5A3 3 0 007.5 10.5M16 6h3.5v1.5a3 3 0 01-3 3" /><path d="M12 13v4M8.5 20h7M10 17h4" /></>)
export const IconAdmin = svg(<><path d="M12 3l7.5 3v5.5c0 4.5-3 7.8-7.5 9.5-4.5-1.7-7.5-5-7.5-9.5V6L12 3z" /><path d="M9 12l2.2 2.2L15.5 10" /></>)
export const IconClose = svg(<><path d="M6.5 6.5l11 11M17.5 6.5l-11 11" /></>)
export const IconBack = svg(<><path d="M15 5l-7 7 7 7" /></>)
export const IconChevron = svg(<><path d="M6 3.5l4.5 4.5L6 12.5" /></>, 16)
export const IconChevronDown = svg(<><path d="M3.5 6l4.5 4.5L12.5 6" /></>, 16)
export const IconExternal = svg(<><path d="M5 11l6-6M6 5h5v5" /></>, 16)
export const IconSearch = svg(<><circle cx="11" cy="11" r="6.5" /><path d="M16 16l4 4" /></>)
export const IconPlus = svg(<><path d="M12 5v14M5 12h14" /></>, 24, { strokeWidth: 2.2 })
export const IconMinus = svg(<><path d="M5 12h14" /></>, 24, { strokeWidth: 2.2 })
export const IconMore = svg(
  <><circle cx="5.5" cy="12" r="1.8" /><circle cx="12" cy="12" r="1.8" /><circle cx="18.5" cy="12" r="1.8" /></>,
  24,
  { fill: 'currentColor', stroke: 'none' },
)
export const IconGear = svg(<><circle cx="12" cy="12" r="3" /><path d="M12 3v2.5M12 18.5V21M3 12h2.5M18.5 12H21M5.6 5.6l1.8 1.8M16.6 16.6l1.8 1.8M5.6 18.4l1.8-1.8M16.6 7.4l1.8-1.8" /></>, 24, { strokeWidth: 1.8 })
export const IconCalendar = svg(<><rect x="3.5" y="5" width="17" height="15" rx="3" /><path d="M3.5 10h17M8 3v4M16 3v4" /></>, 24, { strokeWidth: 1.8 })
export const IconGlobe = svg(<><circle cx="12" cy="12" r="8.5" /><path d="M3.5 12h17M12 3.5c2.5 2.8 2.5 14.2 0 17M12 3.5c-2.5 2.8-2.5 14.2 0 17" /></>, 24, { strokeWidth: 1.8 })
export const IconChat = svg(<><path d="M4 6.5A2.5 2.5 0 016.5 4h11A2.5 2.5 0 0120 6.5v8a2.5 2.5 0 01-2.5 2.5H10l-4.5 3.5V17A2.5 2.5 0 014 14.5z" /></>, 24, { strokeWidth: 1.8 })
export const IconLink = svg(<><path d="M10 14a4 4 0 005.7 0l3-3a4 4 0 00-5.7-5.7l-1 1" /><path d="M14 10a4 4 0 00-5.7 0l-3 3a4 4 0 005.7 5.7l1-1" /></>, 24, { strokeWidth: 1.8 })
export const IconInfo = svg(<><circle cx="12" cy="12" r="8.5" /><path d="M12 11v5M12 8h.01" /></>, 24, { strokeWidth: 1.8 })
export const IconAlert = svg(<><circle cx="12" cy="12" r="8.5" /><path d="M12 7.5v5.5M12 16.5h.01" /></>, 24, { strokeWidth: 1.8 })
export const IconFlag = svg(<><path d="M5.5 21V4" /><path d="M5.5 4.5h11l-2 4 2 4h-11" /></>, 24, { strokeWidth: 1.8 })
/** Крупная галочка в круге — экран успеха («Отправлено»). */
export const IconSent = svg(<><circle cx="24" cy="24" r="21" /><path d="M14 24.5l7 7L34 18" /></>, 48, { strokeWidth: 3 })
