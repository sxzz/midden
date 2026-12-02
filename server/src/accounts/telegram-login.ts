import { encodeCredential } from '#platforms/telegram/credential.ts'
import { TELEGRAM_PROVIDER } from '#platforms/telegram/index.ts'
import { TelegramLogins } from '#platforms/telegram/login.ts'
import { TELEGRAM_APP_MISSING, telegramApp } from '#settings.ts'
import {
  storeAccount,
  type AccountsContext,
  type AccountScope,
} from './accounts.ts'
import type { TelegramConnector, TL } from '#platforms/telegram/api.ts'

/** What a login's start says of the account it is to make. */
export interface LoginMeta {
  scope?: AccountScope
  name?: string
}

export type AccountLogins = TelegramLogins<LoginMeta>

/** A Telegram account as its owner knows it: its name, else its username. */
function displayName(user: TL): string {
  const name = [user.firstName, user.lastName]
    .filter((part) => typeof part === 'string' && part)
    .join(' ')
  return name || (typeof user.username === 'string' ? user.username : '')
}

/**
 * Telegram accounts signed in by QR code become capture accounts: as the
 * application the admin entered, their session sealed like any credential.
 */
export function telegramLogins(
  ctx: AccountsContext,
  connector: TelegramConnector,
): AccountLogins {
  return new TelegramLogins<LoginMeta>({
    connector,
    app: () => telegramApp(ctx.db),
    appMissing: TELEGRAM_APP_MISSING,
    store: (login, userId, meta) =>
      storeAccount(
        ctx,
        'telegram',
        TELEGRAM_PROVIDER,
        encodeCredential(login.credential),
        {
          accountId: String(login.self.id ?? ''),
          username:
            typeof login.self.username === 'string' ? login.self.username : '',
        },
        { userId, scope: meta.scope },
        meta.name?.trim() || displayName(login.self).slice(0, 30),
      ),
  })
}
