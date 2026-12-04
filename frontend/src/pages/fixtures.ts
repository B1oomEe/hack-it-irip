export const hack = {
  id: 5, status: 'pool', title: 'Хакатон Бета', organizer: 'Бета', description: '', format: 'online',
  location: '', website: '', registration_url: '', starts_on: '2026-11-01', ends_on: '2026-11-02',
  prize: '', team_size: '', tags: [], banner_url: 'http://x/b.png', links: [],
}
export const part = {
  id: 7, can_manage: true, cases: [{ id: 1, title: 'Кейс 1', description: '', prize: '', selected: false, track: '' }],
  finished_at: null, hackathon: hack, notes: [], outcome_place: null, outcome_stage_id: null,
  participating_since: null, polls: [],
  roster: [{ user: { id: 10, display_name: 'Иван', username: 'ivan' }, has_started_bot: true }],
  stages: [{ id: 1, title: 'Отборочный', sort: 0, is_post_results: false, starts_on: null, ends_on: null, events: [] }],
  status: 'participating', team: { id: 1, name: 'Команда А', captain_id: 10, has_chat: true },
  // разрешённые переходы с сервера (капитану): из «участвуем» — только «не участвуем»
  next_statuses: ['declined'],
}
export const teamDetail = {
  id: 1, name: 'Команда А', captain_id: 10, has_chat: true, invitations: [], participations: [],
  members: [
    { id: 10, display_name: 'Иван', username: 'ivan', has_started_bot: true },
    { id: 11, display_name: 'Пётр', username: null, has_started_bot: false },
  ],
}
