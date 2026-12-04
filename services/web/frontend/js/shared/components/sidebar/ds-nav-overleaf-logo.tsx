import { useActiveOverallTheme } from '@/shared/hooks/use-active-overall-theme'
import getMeta from '@/utils/meta'
import overleafLogo from '@/shared/svgs/overleaf-a-ds-solution-mallard.svg'
import overleafLogoDark from '@/shared/svgs/overleaf-a-ds-solution-mallard-dark.svg'

export function DsNavOverleafLogo() {
  const appName = getMeta('ol-ExposedSettings')?.appName ?? 'Overleaf'
  const activeOverallTheme = useActiveOverallTheme()
  // the custom header logo (OVERLEAF_HEADER_IMAGE_URL, _LIGHT, _DARK) where the navigation bar is hidden (trash, library)
  const navbar = getMeta('ol-navbar')
  const customLogo =
    activeOverallTheme === 'dark' ? navbar?.customLogoDark : navbar?.customLogo

  return (
    <div className="ds-nav-page-switcher-logo">
      <a href="/" aria-label={appName}>
        {customLogo ? (
          <img src={customLogo} alt={appName} width="130" />
        ) : (
          <img
            src={activeOverallTheme === 'dark' ? overleafLogoDark : overleafLogo}
            alt="Overleaf, A Digital Science Solution"
            height="59"
            width="130"
          />
        )}
      </a>
    </div>
  )
}
