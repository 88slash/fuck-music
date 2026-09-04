import React from 'react';

export interface BrandLogoProps {
  /** 尺寸预设 */
  size?: 'sm' | 'md' | 'lg';
  /** 是否展示文字品牌标，默认 true */
  showText?: boolean;
  /** 点击回调 */
  onClick?: () => void;
  /** 额外容器类名 */
  className?: string;
}

/**
 * fuck-music 专属动态品牌标志
 * - 图形结合：字母「F」+ 音乐八分音符「♪」+ 律动音频扩散波（Audio Pulse Waves）
 * - 动态跟随当前选中的平台主题色（--accent）进行平滑渐变映射
 * - 内置 Squircle 微拟物微晶磨砂容器、顶部内高光与呼吸投影
 */
export const BrandLogo: React.FC<BrandLogoProps> = ({
  size = 'md',
  showText = true,
  onClick,
  className = '',
}) => {
  const sizeMap = {
    sm: {
      box: 'size-7 rounded-[9px]',
      icon: 18,
      textSize: 'text-[13px]',
    },
    md: {
      box: 'size-9 rounded-[11px]',
      icon: 22,
      textSize: 'text-[15px]',
    },
    lg: {
      box: 'size-12 rounded-[14px]',
      icon: 28,
      textSize: 'text-[18px]',
    },
  };

  const conf = sizeMap[size];

  return (
    <div
      onClick={onClick}
      className={`group flex items-center gap-2.5 select-none ${
        onClick ? 'cursor-pointer' : ''
      } ${className}`}
      title="fuck-music 聚合音乐"
    >
      {/* 标志性品牌图标容器 */}
      <div
        className={`relative flex items-center justify-center shrink-0 text-white ${conf.box} transition-all duration-500 ease-spring group-hover:scale-105 group-hover:rotate-[-2deg] group-active:scale-95`}
        style={{
          background:
            'linear-gradient(135deg, var(--accent) 0%, color-mix(in srgb, var(--accent) 65%, #380b61) 100%)',
          boxShadow:
            '0 4px 18px -2px var(--accent-soft), 0 0 12px -2px var(--accent-soft), inset 0 1.2px 1.2px rgba(255, 255, 255, 0.45)',
          border: '1px solid rgba(255, 255, 255, 0.22)',
        }}
      >
        {/* 精致光晕与流光粒子 */}
        <div className="pointer-events-none absolute inset-0 rounded-[inherit] overflow-hidden">
          <div className="absolute -top-[50%] -left-[50%] size-[200%] bg-gradient-to-br from-white/20 via-transparent to-transparent opacity-60 group-hover:opacity-100 transition-opacity duration-300" />
        </div>

        {/* 矢量 Mark：F 字母 + 律动音符 + 声波 */}
        <svg
          width={conf.icon}
          height={conf.icon}
          viewBox="0 0 28 28"
          fill="none"
          xmlns="http://www.w3.org/2000/svg"
          className="relative z-10 transition-transform duration-300 group-hover:scale-105"
        >
          {/* F 字母顶部主横梁 */}
          <rect x="6" y="5" width="11" height="3" rx="1.5" fill="white" />

          {/* F 字母中间声波横梁 */}
          <rect
            x="6"
            y="10.5"
            width="8"
            height="2.8"
            rx="1.4"
            fill="white"
            className="transition-all duration-300 group-hover:w-[9px]"
          />

          {/* 垂直音符主干 */}
          <rect x="6" y="5" width="3.2" height="12.5" rx="1.6" fill="white" />

          {/* 底部音符圆润符头（略带倾角） */}
          <ellipse
            cx="8.5"
            cy="17.8"
            rx="4"
            ry="3.2"
            transform="rotate(-18 8.5 17.8)"
            fill="white"
          />

          {/* 右侧内圈声波弧线 */}
          <path
            d="M 18 8 A 4.8 4.8 0 0 1 18 16"
            stroke="white"
            strokeWidth="2"
            strokeLinecap="round"
            opacity="0.95"
            className="transition-all duration-300 group-hover:translate-x-0.5 group-hover:opacity-100"
          />

          {/* 右侧外圈声波弧线 */}
          <path
            d="M 21.8 5.8 A 8.8 8.8 0 0 1 21.8 18.2"
            stroke="white"
            strokeWidth="1.9"
            strokeLinecap="round"
            opacity="0.55"
            className="transition-all duration-300 group-hover:translate-x-1 group-hover:opacity-85"
          />
        </svg>
      </div>

      {/* 品牌文字标（Wordmark） */}
      {showText && (
        <div className="flex items-baseline tracking-tight font-black select-none">
          <span className={`text-[var(--text-primary)] font-extrabold ${conf.textSize} transition-colors duration-300`}>
            Fuck
          </span>
          <span
            className={`font-black ${conf.textSize} transition-colors duration-500`}
            style={{
              color: 'var(--accent)',
              textShadow: '0 0 16px var(--accent-soft)',
            }}
          >
            music
          </span>
        </div>
      )}
    </div>
  );
};
