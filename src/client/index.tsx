import { OverlayBar } from './OverlayBar'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-session/client'

export const inject = ['slots', 'sessions', 'remote']

export function apply(ctx: Context) {
  ctx.slots.inject('shell.overlay', () => ctx.slots.register({
    name: 'shell.overlay', id: 'seekdive-companion',
    inject: () => ({
      resolveSession: id => ctx.sessions.binding(id)?.session,
      speech: () => ctx.get('remote.speech')
    })
  }, OverlayBar))
}
