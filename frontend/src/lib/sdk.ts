import { isDemo } from '../demo/session'

// В демо не загружаем даже код SDK: он умеет восстанавливать launch params из хранилища.
export const sdk = isDemo ? undefined : await import('@telegram-apps/sdk-react')
