import { Link } from '../lib/router';
import { useMe } from '../lib/me';
import { useTheme } from '../lib/theme';
import { AutoThemeIcon, AvatarIcon, MoonIcon, SunIcon } from './Icons';

export function Header() {
  const me = useMe();
  const [theme, cycleTheme] = useTheme();
  const ThemeIcon = theme === 'light' ? SunIcon : theme === 'dark' ? MoonIcon : AutoThemeIcon;
  const themeLabel = theme === 'system' ? 'Theme: follow device' : `Theme: ${theme}`;

  return (
    <header className="header">
      <div className="header-inner">
        <Link href="/" className="brand">Events</Link>
        <div className="header-actions">
          <button type="button" className="icon-btn" onClick={cycleTheme} aria-label={themeLabel} title={themeLabel}>
            <ThemeIcon />
          </button>
          {me.isLoggedIn ? (
            <Link href="/" className="avatar-btn" aria-label="Your dashboard">
              <AvatarIcon />
            </Link>
          ) : (
            <button type="button" className="btn btn-small" onClick={me.signIn}>Log in</button>
          )}
        </div>
      </div>
    </header>
  );
}
