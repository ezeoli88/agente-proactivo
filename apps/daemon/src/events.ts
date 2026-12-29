import type { DaemonEvent } from "@agente-proactivo/shared";

export type EventSubscriber = (event: DaemonEvent) => void;

export class EventHub {
  private subscribers = new Set<EventSubscriber>();

  subscribe(fn: EventSubscriber): () => void {
    this.subscribers.add(fn);
    return () => {
      this.subscribers.delete(fn);
    };
  }

  emit(event: DaemonEvent): void {
    for (const fn of this.subscribers) {
      try {
        fn(event);
      } catch (err) {
        console.error("[events] subscriber error:", err);
      }
    }
  }

  get subscriberCount(): number {
    return this.subscribers.size;
  }
}
