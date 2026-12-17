export function Header({ docs = false }: { docs?: boolean }) {
  return <header>
    <nav aria-label="Разделы">
      <a href="/sdo/" className="brand" aria-label="ХАК ИТ">
        <svg width="37" height="36" viewBox="0 0 37 36" aria-hidden="true">
          <path d="M5 8h26M2 27h26M15 2 7 34M30 2l-8 32" fill="none" stroke="currentColor" strokeWidth="4" />
          <path d="M12 18h16" stroke="#91d8ff" strokeWidth="4" />
        </svg>
        <span>ХАК ИТ</span>
      </a>
      <a href="/sdo/" aria-current={!docs ? 'page' : undefined}>Хакатоны</a>
      <a href="/sdo/docs/" aria-current={docs ? 'page' : undefined}>Разработчику</a>
    </nav>
    <span className="demo">Демонстрация ХАК ИТ · неофициальный макет СДО</span>
  </header>
}
