import { useEffect } from 'react'
import { HardDrive, Headphones, Monitor, Search, Settings2, X } from 'lucide-react'
import type { MessageDescriptor } from '@lingui/core'
import { msg } from '@lingui/core/macro'
import { useLingui } from '@lingui/react'
import { cn } from '../../lib/format'

export type SettingsTab = 'general' | 'playback' | 'cache' | 'desktop'

const TABS: Array<{
  id: SettingsTab
  label: MessageDescriptor
  icon: typeof Settings2
}> = [
  { id: 'general', label: msg`通用`, icon: Settings2 },
  { id: 'playback', label: msg`播放`, icon: Headphones },
  { id: 'cache', label: msg`缓存`, icon: HardDrive },
  { id: 'desktop', label: msg`桌面`, icon: Monitor },
]

const SEARCH_TERMS: Record<SettingsTab, string[]> = {
  general: [
    '外观',
    '主题',
    '配色',
    '语言',
    '页面切换动画',
    '切换动画',
    '过渡动画',
    '推入',
    '缩放',
    '弹出',
    '标签栏',
    '标签栏样式',
    '标签页风格',
    '分段胶囊',
    '分段',
    'tab',
    'tab style',
    'segmented',
    'animation',
    'transition',
    'slide',
    'zoom',
    'sheet',
    'appearance',
    'theme',
    'palette',
    'language',
  ],
  playback: [
    'Spleeter',
    '智能伴奏',
    '人声分离',
    '一键安装',
    '播放器样式',
    '封面',
    '黑胶',
    '磁带',
    '播放页背景',
    '播放页过渡动画',
    '播放页',
    '播放背景',
    '背景',
    '淡入',
    '从底部滑入',
    '缩放淡入',
    '从封面展开',
    '无动画',
    '动画',
    '过渡动画',
    'backdrop',
    'background',
    'now playing transition',
    'fade',
    'slide-up',
    'transition',
    'animation',
    '音量均衡',
    '交叉渐入渐出',
    '交叉淡化',
    '淡入淡出',
    '交叉时长',
    'crossfade',
    'fade',
    'crossfade duration',
    '剩余时间',
    '总时长',
    '进度条',
    '音源匹配',
    '解灰',
    '其他版本',
    '提示',
    '通知',
    '听歌打卡',
    'player style',
    'cover',
    'vinyl',
    'cassette',
    'loudness',
    'normalization',
    'remaining time',
    'duration',
    'source',
    'unblock',
    'alternative',
    'scrobble',
  ],
  cache: [
    '音乐缓存',
    '缓存品质',
    '最大缓存容量',
    '缓存列表',
    '下载目录',
    '清除缓存',
    'cache',
    'quality',
    'storage',
    'downloads',
    'clear',
  ],
  desktop: [
    '桌面',
    '手机遥控',
    '遥控密码',
    '开发者工具',
    '快捷键',
    'desktop',
    'remote',
    'password',
    'devtools',
    'shortcuts',
  ],
}

export function SettingsNav({
  active,
  query,
  onQueryChange,
  onSelect,
}: {
  active: SettingsTab
  query: string
  onQueryChange: (value: string) => void
  onSelect: (tab: SettingsTab) => void
}) {
  const { i18n } = useLingui()
  const normalized = query.trim().toLowerCase()
  const visible = TABS.filter((tab) => {
    if (!normalized) return true
    const haystack = [
      i18n._(tab.label),
      ...SEARCH_TERMS[tab.id],
    ]
      .join(' ')
      .toLowerCase()
    return haystack.includes(normalized)
  })

  // Searching for a setting should reveal the matching panel immediately,
  // rather than leaving the previously active panel on screen.
  useEffect(() => {
    if (!normalized || !visible.length) return
    if (!visible.some((tab) => tab.id === active)) {
      onSelect(visible[0].id)
    }
    // `visible` is derived from the query and labels above.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [normalized, active, onSelect])

  return (
    <aside className="settings-nav" aria-label={i18n._(msg`设置分类`)}>
      <label className="settings-search h-8 rounded-full border-0 bg-black/[0.04] px-3 text-ink-4 transition-all duration-200 focus-within:bg-white focus-within:shadow-[0_6px_20px_rgba(0,0,0,0.07)] focus-within:ring-2 focus-within:ring-black/[0.08] dark:bg-white/[0.07] dark:text-white/40 dark:focus-within:bg-white/[0.12] dark:focus-within:ring-white/15">
        <Search className="h-3.5 w-3.5 shrink-0" strokeWidth={1.8} />
        <input
          type="search"
          value={query}
          onChange={(event) => onQueryChange(event.target.value)}
          placeholder={i18n._(msg`搜索`)}
          aria-label={i18n._(msg`搜索设置`)}
        />
        {query ? (
          <button
            type="button"
            aria-label={i18n._(msg`清除搜索`)}
            title={i18n._(msg`清除搜索`)}
            // Keep the caret in the field while clearing.
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => onQueryChange('')}
            // Keep the 30px search row; expand only the hit area (16 + 20).
            className="pressable relative flex h-4 w-4 shrink-0 items-center justify-center rounded-full transition-colors hover:bg-black/10 hover:text-ink-2 after:absolute after:-inset-2.5 after:content-[''] dark:hover:bg-white/15 dark:hover:text-white"
          >
            <X className="h-3 w-3" />
          </button>
        ) : null}
      </label>

      <nav className="settings-nav__list" role="tablist">
        {visible.map((tab) => {
          const Icon = tab.icon
          const selected = active === tab.id
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={selected}
              onClick={() => onSelect(tab.id)}
              className={cn('settings-nav__item', selected && 'is-active')}
            >
              <Icon className="h-4 w-4 shrink-0" strokeWidth={1.75} />
              <span>{i18n._(tab.label)}</span>
            </button>
          )
        })}
      </nav>

      {!visible.length ? (
        <p className="settings-nav__empty">
          {i18n._(msg`没有匹配的设置`)}
        </p>
      ) : null}
    </aside>
  )
}
