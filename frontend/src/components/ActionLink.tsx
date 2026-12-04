import { PressA, buttonClass } from './ui'

/** Внешняя ссылка действия события: «Перейти ↗» маленькой вторичной кнопкой (спека §1.4), в новой вкладке.
 *  В списке таких ссылок несколько — имя для скринридера говорит, куда: «Перейти: {title}». */
export default function ActionLink({ href, title }: { href: string; title: string }) {
  return (
    <PressA
      href={href}
      target="_blank"
      rel="noopener"
      aria-label={`Перейти: ${title}`}
      className={`${buttonClass('secondary', 'sm')} whitespace-nowrap no-underline`}
    >
      Перейти
      {/* неразрывный пробел: обычный в начале flex-элемента схлопнулся бы («Перейти↗») */}
      <span aria-hidden="true">{'\u00a0'}↗</span>
    </PressA>
  )
}
