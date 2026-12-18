import type { SVGProps } from "react";

type IconProps = SVGProps<SVGSVGElement> & { size?: number };

function Svg({ size = 16, children, ...props }: IconProps) {
	return (
		<svg
			width={size}
			height={size}
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			strokeWidth={1.6}
			strokeLinecap="round"
			strokeLinejoin="round"
			aria-hidden="true"
			{...props}
		>
			{children}
		</svg>
	);
}

export const IconHome = (p: IconProps) => (
	<Svg {...p}>
		<rect x="3" y="3" width="7" height="7" rx="1.5" />
		<rect x="14" y="3" width="7" height="7" rx="1.5" />
		<rect x="3" y="14" width="7" height="7" rx="1.5" />
		<rect x="14" y="14" width="7" height="7" rx="1.5" />
	</Svg>
);

export const IconFolder = (p: IconProps) => (
	<Svg {...p}>
		<path d="M3 6.5A1.5 1.5 0 0 1 4.5 5h4.2l2 2H19.5A1.5 1.5 0 0 1 21 8.5v9A1.5 1.5 0 0 1 19.5 19h-15A1.5 1.5 0 0 1 3 17.5z" />
	</Svg>
);

export const IconFile = (p: IconProps) => (
	<Svg {...p}>
		<path d="M6 3h8l4 4v14H6z" />
		<path d="M14 3v4h4" />
	</Svg>
);

export const IconImage = (p: IconProps) => (
	<Svg {...p}>
		<rect x="3" y="4" width="18" height="16" rx="2" />
		<circle cx="8.5" cy="9.5" r="1.5" />
		<path d="M21 15l-5-5-8 8" />
	</Svg>
);

export const IconShare = (p: IconProps) => (
	<Svg {...p}>
		<path d="M10 13a5 5 0 0 0 7.54.54l2.46-2.46a5 5 0 0 0-7.07-7.07L11.5 5.44" />
		<path d="M14 11a5 5 0 0 0-7.54-.54l-2.46 2.46a5 5 0 0 0 7.07 7.07l1.42-1.42" />
	</Svg>
);

export const IconCloud = (p: IconProps) => (
	<Svg {...p}>
		<path d="M6.5 19h11a4 4 0 0 0 .8-7.92A5.5 5.5 0 0 0 7.6 9.2 4 4 0 0 0 6.5 19z" />
	</Svg>
);

export const IconKey = (p: IconProps) => (
	<Svg {...p}>
		<circle cx="7.5" cy="15.5" r="4" />
		<path d="M10.5 12.5L20 3" />
		<path d="M16 7l3 3" />
		<path d="M18 5l2.5 2.5" />
	</Svg>
);

export const IconClock = (p: IconProps) => (
	<Svg {...p}>
		<circle cx="12" cy="12" r="9" />
		<path d="M12 7v5l3 2" />
	</Svg>
);

export const IconTrash = (p: IconProps) => (
	<Svg {...p}>
		<path d="M3 6h18" />
		<path d="M8 6V4h8v2" />
		<path d="M6 6l1 14h10l1-14" />
	</Svg>
);

export const IconUpload = (p: IconProps) => (
	<Svg {...p}>
		<path d="M12 16V4" />
		<path d="M7 9l5-5 5 5" />
		<path d="M4 20h16" />
	</Svg>
);

export const IconDownload = (p: IconProps) => (
	<Svg {...p}>
		<path d="M12 4v12" />
		<path d="M7 11l5 5 5-5" />
		<path d="M4 20h16" />
	</Svg>
);

export const IconSearch = (p: IconProps) => (
	<Svg {...p}>
		<circle cx="11" cy="11" r="7" />
		<path d="M20 20l-3.5-3.5" />
	</Svg>
);

export const IconRefresh = (p: IconProps) => (
	<Svg {...p}>
		<path d="M20 11a8 8 0 1 0 2 5.3" />
		<path d="M20 4v7h-7" />
	</Svg>
);

export const IconGrid = (p: IconProps) => (
	<Svg {...p}>
		<rect x="3" y="3" width="7" height="7" rx="1" />
		<rect x="14" y="3" width="7" height="7" rx="1" />
		<rect x="3" y="14" width="7" height="7" rx="1" />
		<rect x="14" y="14" width="7" height="7" rx="1" />
	</Svg>
);

export const IconList = (p: IconProps) => (
	<Svg {...p}>
		<path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01" />
	</Svg>
);

export const IconSun = (p: IconProps) => (
	<Svg {...p}>
		<circle cx="12" cy="12" r="4" />
		<path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41" />
	</Svg>
);

export const IconMoon = (p: IconProps) => (
	<Svg {...p}>
		<path d="M20 14.5A8.5 8.5 0 1 1 9.5 4a7 7 0 0 0 10.5 10.5z" />
	</Svg>
);

export const IconEdit = (p: IconProps) => (
	<Svg {...p}>
		<path d="M12 20h9" />
		<path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z" />
	</Svg>
);

export const IconPlus = (p: IconProps) => (
	<Svg {...p}>
		<path d="M12 5v14M5 12h14" />
	</Svg>
);

export const IconLock = (p: IconProps) => (
	<Svg {...p}>
		<rect x="5" y="11" width="14" height="10" rx="2" />
		<path d="M8 11V7a4 4 0 0 1 8 0v4" />
	</Svg>
);

export const IconLogout = (p: IconProps) => (
	<Svg {...p}>
		<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
		<path d="M16 17l5-5-5-5" />
		<path d="M21 12H9" />
	</Svg>
);

export const IconChevronLeft = (p: IconProps) => (
	<Svg {...p}>
		<path d="M15 18l-6-6 6-6" />
	</Svg>
);

export const IconChevronRight = (p: IconProps) => (
	<Svg {...p}>
		<path d="M9 18l6-6-6-6" />
	</Svg>
);

export const IconClose = (p: IconProps) => (
	<Svg {...p}>
		<path d="M18 6L6 18M6 6l12 12" />
	</Svg>
);

export const IconCopy = (p: IconProps) => (
	<Svg {...p}>
		<rect x="9" y="9" width="12" height="12" rx="2" />
		<path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
	</Svg>
);

export const IconGitHub = (p: IconProps) => (
	<Svg {...p}>
		<path d="M9 19c-4.3 1.4-4.3-2.5-6-3m12 5v-3.5c0-1 .1-1.4-.5-2 2.8-.3 5.5-1.4 5.5-6a4.6 4.6 0 0 0-1.3-3.2 4.2 4.2 0 0 0-.1-3.2s-1.1-.3-3.5 1.3a12.3 12.3 0 0 0-6.2 0C6.5 2.8 5.4 3.1 5.4 3.1a4.2 4.2 0 0 0-.1 3.2A4.6 4.6 0 0 0 4 9.5c0 4.6 2.7 5.7 5.5 6-.6.6-.6 1.2-.5 2V21" />
	</Svg>
);
