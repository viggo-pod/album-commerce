import type { ReactNode } from 'react';
import { ColorModeToggleLogo, LanguageToggleLogo } from '../design-system.js';
import styles from './mobile-app-shell.module.css';

// 统一移动端顶部状态栏：固定为「左侧品牌或返回+层级锚定栏」+「右侧语言、深浅模式与商家登录态退出操作」
export function MobileTopBar({
  left,
  right,
}: {
  left: ReactNode;
  right?: ReactNode;
}) {
  return (
    <header className={styles.topBar}>
      <div className={styles.topLeft}>{left}</div>
      <div className={styles.topActions}>
        <LanguageToggleLogo />
        <ColorModeToggleLogo />
        {right}
      </div>
    </header>
  );
}
