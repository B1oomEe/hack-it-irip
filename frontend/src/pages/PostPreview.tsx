import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { api } from '../api/client'
import type { components } from '../api/schema'
import { InlineError, useToast } from '../components/feedback'
import { Textarea } from '../components/pickers'
import Sheet, { SheetFooter, useSheet } from '../components/Sheet'
import { SheetHeader } from '../components/sheets'
import { Button, Field, Segmented } from '../components/ui'
import { errorText, unwrap } from '../lib/api'
import { haptic } from '../lib/haptics'

type Kind = components['schemas']['ImageKind']
type Draft = components['schemas']['PostDraftOut']

/** Тексты шторки поста (спека §5: «Баннер хака / Сгенерировать», «Опубликовать в чат»). */
export const POST_TITLE = 'Пост с опросом'
const IMAGE = 'Картинка'
const BANNER = 'Баннер хака'
const GENERATE = 'Сгенерировать'
const NO_BANNER = 'У хака нет баннера'
const CREATE = 'Создать пост'
const RECREATE = 'Создать заново'
const TEXT = 'Текст поста'
const SAVE_TEXT = 'Сохранить правки'
const REGEN_TEXT = 'Перегенерировать текст'
const REGEN_IMAGE = 'Перегенерировать картинку'
const PUBLISH = 'Опубликовать в чат'
const PUBLISHED = 'Опубликовано в чат команды'
const NO_CHAT = 'Не удалось опубликовать: к команде не привязан чат. Добавьте бота в чат команды и привяжите его.'

function PostImage({ draft }: { draft: Draft }) {
  const img = useQuery({
    queryKey: ['post-image', draft.id, draft.image_kind, draft.has_image],
    enabled: draft.has_image,
    queryFn: async () => {
      const r = await api.GET('/api/post-drafts/{draft_id}/image', { params: { path: { draft_id: draft.id } }, parseAs: 'blob' })
      if (!r.response.ok) throw new Error('Не удалось загрузить картинку')
      return typeof URL.createObjectURL === 'function' ? URL.createObjectURL(r.data as Blob) : ''
    },
  })
  if (!draft.has_image) return null
  if (img.error) return <InlineError error={img.error} />
  return img.data ? <img src={img.data} alt="Картинка поста" className="max-h-64 rounded-(--radius-inner)" /> : null
}

/**
 * Пост с опросом в чат команды — шторкой (`tall`, спека §2 «Управление участием»): картинка —
 * сегмент «Баннер хака / Сгенерировать» (без баннера первый недоступен с подписью), превью
 * картинки и текст поста, закреплённая «Опубликовать в чат». Превью и есть проверка —
 * подтверждения нет. Опубликовали — тост, шторка уезжает; участие переходит в «предложен».
 */
export default function PostSheet({ partId, bannerUrl, onClose }: { partId: number; bannerUrl: string; onClose: () => void }) {
  const qc = useQueryClient()
  const toast = useToast()
  const hasBanner = !!bannerUrl
  const [kind, setKind] = useState<Kind>(hasBanner ? 'banner' : 'generated')
  const [draft, setDraft] = useState<Draft | null>(null)
  const [text, setText] = useState('')
  const [published, setPublished] = useState(false)
  const apply = (d: Draft) => {
    setDraft(d)
    setText(d.text)
  }

  const make = useMutation({
    mutationFn: async () =>
      unwrap(await api.POST('/api/participations/{part_id}/post-draft', { params: { path: { part_id: partId } }, body: { image_kind: kind } }), 'Не удалось создать пост'),
    onSuccess: apply,
  })
  const regen = useMutation({
    mutationFn: async (what: 'text' | 'image') =>
      unwrap(await api.POST('/api/post-drafts/{draft_id}/regenerate', { params: { path: { draft_id: draft!.id } }, body: { what } }), 'Не удалось перегенерировать'),
    onSuccess: apply,
  })
  const edit = useMutation({
    mutationFn: async () =>
      unwrap(await api.PATCH('/api/post-drafts/{draft_id}', { params: { path: { draft_id: draft!.id } }, body: { text } }), 'Не удалось сохранить текст'),
    onSuccess: apply,
  })
  const publish = useMutation({
    mutationFn: async () => {
      // сначала сохраняем правки текста, если они есть
      if (text !== draft!.text) unwrap(await api.PATCH('/api/post-drafts/{draft_id}', { params: { path: { draft_id: draft!.id } }, body: { text } }), 'Не удалось сохранить текст')
      const r = await api.POST('/api/post-drafts/{draft_id}/publish', { params: { path: { draft_id: draft!.id } } })
      if (r.response.status === 422) throw new Error(NO_CHAT)
      if (!r.response.ok) throw new Error(errorText(r.error, 'Не удалось опубликовать'))
    },
    onSuccess: () => {
      haptic.success()
      toast.show({ kind: 'info', text: PUBLISHED })
      setPublished(true)
      // публикация переводит участие в «предложен»
      qc.invalidateQueries({ queryKey: ['participation', partId] })
      qc.invalidateQueries({ queryKey: ['team'] })
    },
  })

  const busy = make.isPending || regen.isPending || edit.isPending || publish.isPending
  const error = make.error ?? regen.error ?? edit.error ?? publish.error
  const dirty = !!draft && text !== draft.text && !published
  return (
    <Sheet label={POST_TITLE} dirty={dirty} locked={busy} onClose={onClose}>
      <PostBody
        kind={kind}
        setKind={setKind}
        hasBanner={hasBanner}
        bannerUrl={bannerUrl}
        draft={draft}
        text={text}
        setText={setText}
        published={published}
        busy={busy}
        error={error}
        pending={{ make: make.isPending, publish: publish.isPending }}
        onMake={() => make.mutate()}
        onRegen={(what) => regen.mutate(what)}
        onSaveText={() => edit.mutate()}
        onPublish={() => publish.mutate()}
      />
    </Sheet>
  )
}

function PostBody({
  kind, setKind, hasBanner, bannerUrl, draft, text, setText, published, busy, error, pending, onMake, onRegen, onSaveText, onPublish,
}: {
  kind: Kind
  setKind: (k: Kind) => void
  hasBanner: boolean
  bannerUrl: string
  draft: Draft | null
  text: string
  setText: (t: string) => void
  published: boolean
  busy: boolean
  error: unknown
  pending: { make: boolean; publish: boolean }
  onMake: () => void
  onRegen: (what: 'text' | 'image') => void
  onSaveText: () => void
  onPublish: () => void
}) {
  const { close } = useSheet()
  // закрыть — после того как шторка увидела снятый `dirty`
  useEffect(() => {
    if (published) close()
  }, [published, close])
  const options = [
    { value: 'banner' as const, label: BANNER, disabled: !hasBanner, reason: hasBanner ? undefined : NO_BANNER },
    { value: 'generated' as const, label: GENERATE },
  ]
  return (
    <>
      <SheetHeader title={POST_TITLE} />
      <div className="grid gap-4 pt-2">
        <Segmented block label={IMAGE} value={kind} options={options} onChange={setKind} />
        {draft && (
          <>
            {draft.image_kind === 'banner' && hasBanner && (
              <img src={bannerUrl} alt={BANNER} className="max-h-64 rounded-(--radius-inner)" />
            )}
            <PostImage draft={draft} />
            <Field label={TEXT}>
              {({ id, describedBy }) => (
                <Textarea id={id} aria-describedby={describedBy} minRows={6} value={text} onChange={setText} />
              )}
            </Field>
            <div className="flex flex-wrap gap-2">
              <Button variant="secondary" size="sm" disabled={busy || text === draft.text} onClick={onSaveText}>
                {SAVE_TEXT}
              </Button>
              <Button variant="secondary" size="sm" disabled={busy} onClick={() => onRegen('text')}>
                {REGEN_TEXT}
              </Button>
              {draft.image_kind === 'generated' && (
                <Button variant="secondary" size="sm" disabled={busy} onClick={() => onRegen('image')}>
                  {REGEN_IMAGE}
                </Button>
              )}
              <Button variant="secondary" size="sm" disabled={busy} pending={pending.make} onClick={onMake}>
                {RECREATE}
              </Button>
            </div>
          </>
        )}
      </div>
      <SheetFooter error={error}>
        {draft ? (
          <Button variant="primary" size="lg" block disabled={busy && !pending.publish} pending={pending.publish} onClick={onPublish}>
            {PUBLISH}
          </Button>
        ) : (
          <Button variant="primary" size="lg" block pending={pending.make} onClick={onMake}>
            {CREATE}
          </Button>
        )}
      </SheetFooter>
    </>
  )
}
