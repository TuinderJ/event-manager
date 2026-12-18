import { useEffect, useRef, useState } from 'react';
import { useMe } from '../lib/me';
import { navigate } from '../lib/router';
import { EventForm } from './event/EventForm';

export function NewEvent() {
  const me = useMe();
  const known = useRef<Set<bigint> | null>(null);
  const [created, setCreated] = useState(false);

  // The reducer returns no data: open the new event once it shows up in managed_events.
  useEffect(() => {
    if (!created || !known.current || !me.identity) return;
    const fresh = me.managedEvents.find(e => !known.current!.has(e.id) && e.owner.isEqual(me.identity!));
    if (fresh) navigate(`/event/${fresh.code}`, { replace: true });
  }, [created, me.managedEvents, me.identity]);

  if (!me.isLoggedIn) {
    return (
      <div className="page center-text">
        <h1>Log in to create an event</h1>
        <button type="button" className="btn" onClick={me.signIn}>Log in</button>
      </div>
    );
  }

  return (
    <div className="page">
      <h1>New event</h1>
      <section className="card">
        <EventForm
          submitLabel="Create event"
          onCancel={() => navigate('/')}
          onSubmit={async v => {
            if (!me.conn) throw new Error('Not connected yet, try again in a moment');
            known.current = new Set(me.managedEvents.map(e => e.id));
            await me.conn.reducers.createEvent(v);
            setCreated(true);
          }}
        />
      </section>
    </div>
  );
}
