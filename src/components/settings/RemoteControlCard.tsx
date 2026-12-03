import { useCallback, useEffect, useState } from 'react'
import { msg } from '@lingui/core/macro'
import { useLingui } from '@lingui/react'
import { Trans } from '@lingui/react/macro'
import { KeyRound, Loader2, Smartphone } from 'lucide-react'
import { Button } from '@pikoloo/darwin-ui'
import {
  getRemoteControl,
  setRemoteControl,
  type RemoteControlInfo,
} from '../../lib/desktopBridge'
import { cn } from '../../lib/format'
import { toast } from '../../lib/toast'
import { ToggleSwitch } from '../common/ToggleSwitch'

/** Poll while enabled so the listener state and phone count stay current. */
const REFRESH_INTERVAL = 3000

/**
 * LAN phone remote. Off by default; phones connect by entering the password
 * shown here. No QR/pairing token is used.
 */
export function RemoteControlCard() {
  const { i18n } = useLingui()
  const [info, setInfo] = useState<RemoteControlInfo | null>(null)
  const [busy, setBusy] = useState(false)
  const [selected, setSelected] = useState(0)
  const [password, setPassword] = useState('')
  const [passwordDirty, setPasswordDirty] = useState(false)

  const refresh = useCallback(async () => {
    try {
      setInfo(await getRemoteControl())
    } catch {
      // The bridge or API may still be starting; the next poll retries.
    }
  }, [])

  useEffect(() => {
    void refresh()
  }, [refresh])

  useEffect(() => {
    if (!passwordDirty && info?.password) setPassword(info.password)
  }, [info?.password, passwordDirty])

  const enabled = Boolean(info?.enabled)
  useEffect(() => {
    if (!enabled) return
    const timer = window.setInterval(() => void refresh(), REFRESH_INTERVAL)
    return () => window.clearInterval(timer)
  }, [enabled, refresh])

  const update = async (patch: { enabled?: boolean; password?: string }) => {
    if (busy) return
    setBusy(true)
    try {
      setInfo(await setRemoteControl(patch))
      if (patch.password) {
        setPasswordDirty(false)
        toast.success(i18n._(msg`遥控密码已更新，已连接的手机需要重新输入`))
      }
    } catch {
      toast.error(i18n._(msg`手机遥控设置失败，请稍后重试`))
    } finally {
      setBusy(false)
    }
  }

  const savePassword = () => {
    const next = password.trim()
    if (next.length < 4) {
      toast.warning(i18n._(msg`遥控密码至少需要 4 个字符`))
      return
    }
    void update({ password: next })
  }

  const urls = info?.urls ?? []
  const current = urls[Math.min(selected, Math.max(0, urls.length - 1))]
  const phones = info?.phones ?? 0
  const starting = enabled && !info?.listening && !info?.error

  return (
    <section className="apple-card p-6" data-settings-section="desktop">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h2 className="flex items-center gap-2 text-[15px] font-semibold text-ink-1">
            <Smartphone className="h-4 w-4 text-accent" />
            <Trans>手机遥控</Trans>
          </h2>
          <p className="mt-1 max-w-[560px] text-[12px] leading-relaxed text-ink-3">
            <Trans>
              开启后，同一局域网内的手机打开下方地址并输入遥控密码即可控制播放。
            </Trans>
          </p>
        </div>
        <ToggleSwitch
          checked={enabled}
          onChange={(value: boolean) => void update({ enabled: value })}
          aria-label={i18n._(msg`手机遥控`)}
        />
      </div>

      {enabled ? (
        <div className="mt-4">
          {info?.error ? (
            <p className="rounded-[10px] bg-warn/10 px-3 py-2 text-[12px] leading-relaxed text-warn-ink">
              <Trans>遥控端口被占用，请关闭占用该端口的程序后重新开启</Trans>
              {info.port ? ` (${info.port})` : null}
            </p>
          ) : urls.length === 0 ? (
            <p className="text-[12px] leading-relaxed text-ink-3">
              {info?.apiReady === false ? (
                <span className="inline-flex items-center gap-1.5">
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  <Trans>正在启动遥控服务…</Trans>
                </span>
              ) : (
                <Trans>未检测到局域网地址，请确认电脑已连接 Wi-Fi 或有线网络</Trans>
              )}
            </p>
          ) : (
            <div className="flex flex-wrap items-start gap-5">
              <div className="min-w-0 flex-1 space-y-3">
                <p className="text-[12px] leading-relaxed text-ink-2">
                  {starting ? (
                    <span className="inline-flex items-center gap-1.5">
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      <Trans>正在启动遥控服务…</Trans>
                    </span>
                  ) : (
                    <Trans>
                      用手机浏览器打开下方地址，输入遥控密码即可连接。
                    </Trans>
                  )}
                </p>
                <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                  <input
                    type="text"
                    value={password}
                    onChange={(event) => {
                      setPassword(event.target.value)
                      setPasswordDirty(true)
                    }}
                    spellCheck={false}
                    autoComplete="off"
                    aria-label={i18n._(msg`遥控密码`)}
                    placeholder={i18n._(msg`遥控密码`)}
                    className="h-9 min-w-0 flex-1 rounded-[10px] border border-black/10 bg-white/70 px-3 font-mono text-[13px] text-ink-1 outline-none transition focus:border-accent/50 focus:ring-2 focus:ring-accent/15 dark:border-white/15 dark:bg-white/10"
                  />
                  <Button
                    variant="secondary"
                    size="sm"
                    className="shrink-0 rounded-full px-3.5 text-[12px]"
                    loading={busy}
                    onClick={savePassword}
                  >
                    <KeyRound className="mr-1.5 h-3.5 w-3.5" />
                    <Trans>保存密码</Trans>
                  </Button>
                </div>
                {urls.length > 1 ? (
                  <div className="flex flex-wrap gap-1.5">
                    {urls.map((item, index) => (
                      <button
                        key={item.url}
                        type="button"
                        title={item.name}
                        onClick={() => setSelected(index)}
                        className={cn(
                          'rounded-full border px-2.5 py-1 text-[11px] tabular-nums',
                          item === current
                            ? 'border-accent/40 bg-accent/10 text-accent'
                            : 'border-black/10 text-ink-3 hover:text-ink-2',
                        )}
                      >
                        {item.address}
                      </button>
                    ))}
                  </div>
                ) : (
                  <p className="text-[11px] tabular-nums text-ink-3">{current?.address}</p>
                )}
                {current?.url ? (
                  <p className="break-all text-[11px] tabular-nums text-ink-2">
                    {current.url}
                  </p>
                ) : null}
                <p className="text-[11px] text-ink-3">
                  <Trans>已连接 {phones} 台设备</Trans>
                </p>
              </div>
            </div>
          )}
          <p className="mt-4 rounded-[10px] bg-black/4 px-3 py-2 text-[11px] leading-relaxed text-ink-3">
            <Trans>
              首次开启时 Windows 可能弹出防火墙提示，请允许「专用网络」访问。手机与电脑需连接同一网络。
            </Trans>
          </p>
        </div>
      ) : null}
    </section>
  )
}
