// An empty avatar is a plain circle: no built-in mark, letter or name.
export function Avatar({ src, size = 'small' }: { src: string; size?: 'small' | 'large' }) {
  return <span className={`avatar avatar--${size} ${src ? '' : 'avatar--empty'}`} aria-hidden="true">{src && <img src={src} alt="" />}</span>;
}
