import { useEffect, useRef, useState } from 'react';

const THRESHOLD = 70;

/** Pull down from the top of the page to reload. */
export function PullToRefresh() {
  const [pull, setPull] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const startY = useRef<number | null>(null);
  const pullRef = useRef(0);

  useEffect(() => {
    const onStart = (e: TouchEvent) => {
      const blocked = document.body.classList.contains('modal-open');
      startY.current = window.scrollY <= 0 && !blocked ? e.touches[0].clientY : null;
    };
    const onMove = (e: TouchEvent) => {
      if (startY.current === null) return;
      const delta = e.touches[0].clientY - startY.current;
      if (delta <= 0 || window.scrollY > 0) {
        pullRef.current = 0;
        setPull(0);
        return;
      }
      pullRef.current = Math.min(delta * 0.5, 100);
      setPull(pullRef.current);
    };
    const onEnd = () => {
      if (startY.current !== null && pullRef.current >= THRESHOLD) {
        setRefreshing(true);
        window.location.reload();
      } else {
        setPull(0);
      }
      startY.current = null;
      pullRef.current = 0;
    };
    window.addEventListener('touchstart', onStart, { passive: true });
    window.addEventListener('touchmove', onMove, { passive: true });
    window.addEventListener('touchend', onEnd);
    return () => {
      window.removeEventListener('touchstart', onStart);
      window.removeEventListener('touchmove', onMove);
      window.removeEventListener('touchend', onEnd);
    };
  }, []);

  if (pull === 0 && !refreshing) return null;
  return (
    <div className="ptr" style={{ transform: `translate(-50%, ${refreshing ? THRESHOLD : pull}px)` }}>
      <div
        className={`ptr-spinner${refreshing || pull >= THRESHOLD ? ' active' : ''}`}
        style={{ transform: `rotate(${pull * 3}deg)` }}
      />
    </div>
  );
}
