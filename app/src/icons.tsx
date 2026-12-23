// The Envi mark and the few symbols the window uses, drawn on a 24-unit grid.
import type { ReactNode } from "react";

const draw = (paths: ReactNode) => () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {paths}
  </svg>
);

export const Search = draw(<><circle cx="11" cy="11" r="6.5" /><path d="m16 16 4 4" /></>);
export const Plus = draw(<path d="M12 5v14M5 12h14" />);
export const Back = draw(<path d="M14.5 5.5 8 12l6.5 6.5" />);
export const Edit = draw(<path d="M4.5 19.5h4L19 9a2.1 2.1 0 0 0-3-3L5.5 16.5l-1 3Z" />);
export const Sliders = draw(<><path d="M4 8h8M18 8h2M4 16h2M12 16h8" /><circle cx="15" cy="8" r="2.6" /><circle cx="9" cy="16" r="2.6" /></>);

export const Mark = ({ width = 36 }: { width?: number }) => (
  <svg className="mark" width={width} height={width} viewBox="-18 -18 36 36" aria-hidden="true">
    <path fill="currentColor" d="M-14.375 -10.833A18 18 0 0 1 14.375 -10.833C16.783 -7.638 16.356 -3.67 13.758 -2.17C11.368 -0.79 8.351 -1.635 6.857 -4.12A8 8 0 0 0 -6.857 -4.12C-8.351 -1.635 -11.368 -0.79 -13.758 -2.17C-16.356 -3.67 -16.783 -7.638 -14.375 -10.833Z" />
    <circle cx="-11.258" cy="6.5" r="5" fill="#ff5a1f" />
    <circle cy="13" r="5" fill="#ff9b3d" />
    <circle cx="11.258" cy="6.5" r="5" fill="#ffc07a" />
  </svg>
);
