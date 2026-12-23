import {
  Outlet,
  createRootRoute,
  useNavigate,
  type ErrorComponentProps,
} from '@tanstack/react-router'
import { msg } from '@lingui/core/macro'
import { useLingui } from '@lingui/react'
import { Trans } from '@lingui/react/macro'
import { Button, OverlayProvider, ToastProvider } from '@pikoloo/darwin-ui'
import { AppShell } from '../components/layout/AppShell'
import { ToastBridge } from '../components/common/ToastBridge'
import { useDocumentTitle } from '../lib/title'
import { installStickyBars } from '../lib/stickyBars'
import { apiErrorMessage } from '../lib/apiErrors'
import '../styles.css'

export const Route = createRootRoute({
  component: RootComponent,
  notFoundComponent: RootNotFound,
  errorComponent: RootError,
})

// Toggles the hairline under pinned toolbars (see lib/stickyBars.ts).
installStickyBars()

function RootComponent() {
  return (
    <OverlayProvider>
      <ToastProvider>
        <AppShell>
          <Outlet />
        </AppShell>
        <ToastBridge />
      </ToastProvider>
    </OverlayProvider>
  )
}

function RootNotFound() {
  const { i18n } = useLingui()
  const navigate = useNavigate()
  useDocumentTitle(i18n._(msg`页面不存在`))
  return (
    <div className="flex min-h-dvh items-center justify-center px-6">
      <div className="apple-card w-full max-w-[420px] p-8 text-center">
        <p className="eyebrow">404</p>
        <h1 className="headline-lg mt-2">
          <Trans>页面不存在</Trans>
        </h1>
        <p className="mt-2 text-[12px] leading-relaxed text-ink-3">
          <Trans>链接可能已失效，或内容已被移除。</Trans>
        </p>
        <div className="mt-5 flex justify-center">
          <button
            type="button"
            onClick={() => void navigate({ to: '/' })}
            className="pressable cursor-pointer rounded-full bg-accent px-4 py-1.5 text-[12px] text-white hover:bg-accent-hover"
          >
            <Trans>返回首页</Trans>
          </button>
        </div>
      </div>
    </div>
  )
}

function RootError({ error, reset }: ErrorComponentProps) {
  const { i18n } = useLingui()
  useDocumentTitle(i18n._(msg`出错了`))
  const message =
    error instanceof Error
      ? apiErrorMessage(error, i18n._(msg`发生未知错误`))
      : typeof error === 'string'
        ? error
        : i18n._(msg`发生未知错误`)
  return (
    <div className="flex min-h-dvh items-center justify-center px-6">
      <div className="apple-card w-full max-w-[420px] p-8 text-center">
        <p className="eyebrow">
          <Trans>出错了</Trans>
        </p>
        <h1 className="headline-lg mt-2">
          <Trans>页面暂时无法显示</Trans>
        </h1>
        <p className="mt-2 break-words text-[12px] leading-relaxed text-ink-3">
          {message}
        </p>
        <div className="mt-5 flex items-center justify-center gap-2">
          <Button
            variant="primary"
            size="sm"
            className="rounded-full px-4"
            onClick={reset}
          >
            <Trans>重试</Trans>
          </Button>
          <Button
            variant="secondary"
            size="sm"
            className="rounded-full px-4"
            onClick={() => window.location.assign('/')}
          >
            <Trans>返回首页</Trans>
          </Button>
        </div>
      </div>
    </div>
  )
}
