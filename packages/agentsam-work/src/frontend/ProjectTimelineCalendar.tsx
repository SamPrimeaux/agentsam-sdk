import { ChevronLeft, ChevronRight, Plus } from "lucide-react";
import { useMemo, useState } from "react";
import type { DragEvent } from "react";
import type {
  WorkCalendarEvent,
  WorkEventInput,
  WorkProject,
  WorkTicket,
  WorkTicketInput,
} from "../contracts/index";
import type { WorkActions } from "./actions";
import { EventEditor } from "./EventEditor";
import { Drawer, ErrorLine, useAction } from "./shared";

type CalendarView = "month" | "week";
type EventEditorState = { event: WorkCalendarEvent | null; draft?: { start: string; end: string; projectId?: string | null } };

const DAY_MS = 86_400_000;
const atDay = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate());
const addDays = (date: Date, amount: number) => new Date(date.getFullYear(), date.getMonth(), date.getDate() + amount);
const startOfWeek = (date: Date) => addDays(atDay(date), -date.getDay());
const dateKey = (date: Date) => [
  date.getFullYear(),
  String(date.getMonth() + 1).padStart(2, "0"),
  String(date.getDate()).padStart(2, "0"),
].join("-");
const dateAt = (date: Date, hour: number) => new Date(
  date.getFullYear(), date.getMonth(), date.getDate(), hour, 0, 0, 0,
).toISOString();
const sameDate = (left: Date, right: Date) => dateKey(left) === dateKey(right);

function ticketRange(ticket: WorkTicket): { start: Date; end: Date } | null {
  const rawStart = ticket.startAt || ticket.dueAt;
  const rawEnd = ticket.dueAt || ticket.startAt;
  if (!rawStart || !rawEnd) return null;
  const start = atDay(new Date(rawStart));
  const end = atDay(new Date(rawEnd));
  return end < start ? { start: end, end: start } : { start, end };
}

function eventRange(event: WorkCalendarEvent): { start: Date; end: Date } {
  const start = atDay(new Date(event.start));
  const endValue = Date.parse(event.end) > Date.parse(event.start)
    ? new Date(Date.parse(event.end) - 1)
    : new Date(event.start);
  const end = atDay(endValue);
  return end < start ? { start, end: start } : { start, end };
}

function shifted(value: string, delta: number): string {
  return new Date(Date.parse(value) + delta).toISOString();
}

export function ProjectTimelineCalendar({
  project,
  tickets,
  events,
  projects,
  actions,
  onOpenTicket,
  onCreateTicket,
}: {
  project: WorkProject;
  tickets: WorkTicket[];
  events: WorkCalendarEvent[];
  projects: WorkProject[];
  actions: WorkActions;
  onOpenTicket?: (ticket: WorkTicket) => void;
  onCreateTicket?: (defaults?: WorkTicketInput) => void;
}) {
  const [view, setView] = useState<CalendarView>("month");
  const [anchor, setAnchor] = useState(() => new Date());
  const [eventEditor, setEventEditor] = useState<EventEditorState | null>(null);
  const [selectedDay, setSelectedDay] = useState<Date | null>(null);
  const [dropDate, setDropDate] = useState<string | null>(null);
  const { error, run } = useAction();

  const days = useMemo(() => {
    if (view === "week") {
      return Array.from({ length: 7 }, (_, index) => addDays(startOfWeek(anchor), index));
    }
    const first = startOfWeek(new Date(anchor.getFullYear(), anchor.getMonth(), 1));
    const lastDay = new Date(anchor.getFullYear(), anchor.getMonth() + 1, 0);
    const last = addDays(startOfWeek(lastDay), 6);
    const count = Math.round((last.getTime() - first.getTime()) / DAY_MS) + 1;
    return Array.from({ length: count }, (_, index) => addDays(first, index));
  }, [anchor, view]);

  const scheduledTickets = useMemo(() => tickets.filter((ticket) => ticketRange(ticket)), [tickets]);
  const unscheduledTickets = useMemo(() => tickets.filter((ticket) => !ticketRange(ticket) && ticket.status !== "shipped" && ticket.status !== "abandoned"), [tickets]);
  const title = view === "month"
    ? anchor.toLocaleDateString(undefined, { month: "long", year: "numeric" })
    : days[0].toLocaleDateString(undefined, { month: "short", day: "numeric" }) + " – " + days[6].toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });

  const ticketsForDay = (day: Date) => scheduledTickets.filter((ticket) => {
    const range = ticketRange(ticket);
    return range && atDay(day) >= range.start && atDay(day) <= range.end;
  });
  const eventsForDay = (day: Date) => events.filter((event) => {
    const range = eventRange(event);
    return atDay(day) >= range.start && atDay(day) <= range.end;
  });

  const createTicketOn = (day: Date) => {
    if (!actions.createTicket || !onCreateTicket) return;
    onCreateTicket({
      project: project.id,
      startAt: dateAt(day, 9),
      dueAt: dateAt(day, 17),
    });
  };

  const createEventOn = (day: Date) => {
    setEventEditor({
      event: null,
      draft: { start: dateAt(day, 9), end: dateAt(day, 10), projectId: project.id },
    });
  };

  const moveTicket = async (ticketId: string, target: Date) => {
    const ticket = tickets.find((item) => item.id === ticketId);
    if (!ticket || !actions.updateTicket) return;
    const source = ticket.startAt || ticket.dueAt;
    if (!source) return;
    const delta = atDay(target).getTime() - atDay(new Date(source)).getTime();
    const patch: WorkTicketInput = {};
    if (ticket.startAt) patch.startAt = shifted(ticket.startAt, delta);
    if (ticket.dueAt) patch.dueAt = shifted(ticket.dueAt, delta);
    await actions.updateTicket(ticket.id, patch);
  };

  const moveEvent = async (eventId: string, target: Date) => {
    const calendarEvent = events.find((item) => item.id === eventId);
    if (!calendarEvent || calendarEvent.readOnly || !actions.updateEvent) return;
    const delta = atDay(target).getTime() - atDay(new Date(calendarEvent.start)).getTime();
    const patch: WorkEventInput = {
      start: shifted(calendarEvent.start, delta),
      end: shifted(calendarEvent.end, delta),
    };
    await actions.updateEvent(calendarEvent.id, patch);
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>, day: Date) => {
    event.preventDefault();
    setDropDate(null);
    const payload = event.dataTransfer.getData("text/plain");
    if (!payload) return;
    void run(async () => {
      if (payload.startsWith("ticket:")) await moveTicket(payload.slice(7), day);
      if (payload.startsWith("event:")) await moveEvent(payload.slice(6), day);
    });
  };

  const openNewEvent = () => createEventOn(new Date());

  return (
    <section className="aw-project-calendar" aria-label="Project timeline calendar">
      <header className="aw-project-calendar__toolbar">
        <div className="aw-project-calendar__period">
          <div className="aw-project-calendar__stepper">
            <button type="button" aria-label="Previous period" onClick={() => setAnchor((current) => view === "month" ? new Date(current.getFullYear(), current.getMonth() - 1, 1) : addDays(current, -7))}><ChevronLeft size={17}/></button>
            <button type="button" aria-label="Next period" onClick={() => setAnchor((current) => view === "month" ? new Date(current.getFullYear(), current.getMonth() + 1, 1) : addDays(current, 7))}><ChevronRight size={17}/></button>
          </div>
          <h2>{title}</h2>
          <button type="button" className="aw-project-calendar__today" onClick={() => setAnchor(new Date())}>Today</button>
        </div>
        <div className="aw-project-calendar__actions">
          <div className="aw-project-calendar__view" role="group" aria-label="Calendar view">
            <button type="button" data-active={view === "month"} aria-pressed={view === "month"} onClick={() => setView("month")}>Month</button>
            <button type="button" data-active={view === "week"} aria-pressed={view === "week"} onClick={() => setView("week")}>Week</button>
          </div>
          {actions.createEvent ? <button type="button" className="aw-btn" onClick={openNewEvent}><Plus size={14}/> Event</button> : null}
          {actions.createTicket ? <button type="button" className="aw-btn aw-btn--primary" onClick={() => createTicketOn(new Date())}><Plus size={14}/> Work item</button> : null}
        </div>
      </header>

      <ErrorLine message={error} />
      <div className="aw-project-calendar__scroll">
        <div className="aw-project-calendar__grid" data-view={view}>
          {["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((weekday) => (
            <div key={weekday} className="aw-project-calendar__weekday">{weekday}</div>
          ))}
          {days.map((day) => {
            const key = dateKey(day);
            const dayTickets = ticketsForDay(day);
            const dayEvents = eventsForDay(day);
            const today = sameDate(day, new Date());
            const inMonth = day.getMonth() === anchor.getMonth();
            const visibleCount = 4;
            const remaining = Math.max(0, dayTickets.length + dayEvents.length - visibleCount);
            return (
              <div
                key={key}
                className="aw-project-calendar__day"
                data-today={today || undefined}
                data-outside={view === "month" && !inMonth || undefined}
                data-drop-active={dropDate === key || undefined}
                role="group"
                tabIndex={0}
                aria-label={day.toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric", year: "numeric" })}
                onClick={(event) => { if (event.target === event.currentTarget) setSelectedDay(day); }}
                onKeyDown={(event) => { if (event.target === event.currentTarget && (event.key === "Enter" || event.key === " ")) { event.preventDefault(); setSelectedDay(day); } }}
                onDragOver={(event) => { if (actions.updateTicket || actions.updateEvent) { event.preventDefault(); setDropDate(key); } }}
                onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropDate(null); }}
                onDrop={(event) => handleDrop(event, day)}
              >
                <div className="aw-project-calendar__day-head">
                  <button type="button" className="aw-project-calendar__day-number" onClick={() => setSelectedDay(day)}>{day.getDate()}</button>
                  {actions.createTicket ? <button type="button" className="aw-project-calendar__day-add" aria-label={"Create work item on " + key} onClick={() => createTicketOn(day)}><Plus size={13}/></button> : null}
                </div>
                <div className="aw-project-calendar__items">
                  {dayTickets.slice(0, visibleCount).map((ticket) => {
                    const range = ticketRange(ticket);
                    return (
                      <button
                        key={ticket.id}
                        type="button"
                        className="aw-project-calendar__item"
                        data-kind="ticket"
                        data-status={ticket.status}
                        data-range-start={Boolean(range && sameDate(day, range.start)) || undefined}
                        data-range-end={Boolean(range && sameDate(day, range.end)) || undefined}
                        draggable={Boolean(actions.updateTicket)}
                        onDragStart={(event) => { event.dataTransfer.setData("text/plain", "ticket:" + ticket.id); event.dataTransfer.effectAllowed = "move"; }}
                        onClick={(event) => { event.stopPropagation(); onOpenTicket?.(ticket); }}
                        title={ticket.title + (ticket.dueAt ? " · Due " + new Date(ticket.dueAt).toLocaleDateString() : "")}
                      >
                        <span className="aw-project-calendar__item-dot"/>
                        <span>{ticket.title}</span>
                      </button>
                    );
                  })}
                  {dayEvents.slice(0, Math.max(0, visibleCount - Math.min(dayTickets.length, visibleCount))).map((calendarEvent) => {
                    const range = eventRange(calendarEvent);
                    return <button
                      key={calendarEvent.id}
                      type="button"
                      className="aw-project-calendar__item"
                      data-kind="event"
                      data-readonly={calendarEvent.readOnly || undefined}
                      data-range-start={sameDate(day, range.start) || undefined}
                      data-range-end={sameDate(day, range.end) || undefined}
                      draggable={Boolean(actions.updateEvent && !calendarEvent.readOnly)}
                      onDragStart={(event) => { event.dataTransfer.setData("text/plain", "event:" + calendarEvent.id); event.dataTransfer.effectAllowed = "move"; }}
                      onClick={(event) => { event.stopPropagation(); setEventEditor({ event: calendarEvent }); }}
                      title={calendarEvent.title}
                    >
                      <span className="aw-project-calendar__item-dot"/>
                      <span>{calendarEvent.title}</span>
                    </button>;
                  })}
                  {remaining ? <button type="button" className="aw-project-calendar__more" onClick={(event) => { event.stopPropagation(); setSelectedDay(day); }}>+{remaining} more</button> : null}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      <footer className="aw-project-calendar__footer">
        <div>
          <strong>{unscheduledTickets.length} unscheduled work items</strong>
          <span>Drag an item onto a date to set its schedule. Click a date to create a new work item.</span>
        </div>
        {unscheduledTickets.length ? (
          <div className="aw-project-calendar__unscheduled" aria-label="Unscheduled work items">
            {unscheduledTickets.map((ticket) => (
              <button
                key={ticket.id}
                type="button"
                draggable={Boolean(actions.updateTicket)}
                onDragStart={(event) => { event.dataTransfer.setData("text/plain", "ticket:" + ticket.id); event.dataTransfer.effectAllowed = "move"; }}
                onClick={() => onOpenTicket?.(ticket)}
                title={ticket.title}
              >{ticket.title}</button>
            ))}
          </div>
        ) : null}
      </footer>

      {selectedDay ? (
        <Drawer
          title={selectedDay.toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" })}
          onClose={() => setSelectedDay(null)}
          footer={
            <div className="aw-project-calendar__day-actions">
              {actions.createTicket ? <button type="button" className="aw-btn aw-btn--primary" onClick={() => { const day = selectedDay; setSelectedDay(null); if (day) createTicketOn(day); }}><Plus size={14}/> Work item</button> : null}
              {actions.createEvent ? <button type="button" className="aw-btn" onClick={() => { const day = selectedDay; setSelectedDay(null); if (day) createEventOn(day); }}><Plus size={14}/> Event</button> : null}
            </div>
          }
        >
          <div className="aw-project-calendar__day-detail">
            {ticketsForDay(selectedDay).map((ticket) => (
              <button key={ticket.id} type="button" onClick={() => { setSelectedDay(null); onOpenTicket?.(ticket); }}>
                <span className="aw-project-calendar__item-dot"/>
                <span><strong>{ticket.title}</strong><small>{ticket.status} {ticket.dueAt ? "· Due " + new Date(ticket.dueAt).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" }) : ""}</small></span>
              </button>
            ))}
            {eventsForDay(selectedDay).map((calendarEvent) => (
              <button key={calendarEvent.id} type="button" onClick={() => { setSelectedDay(null); setEventEditor({ event: calendarEvent }); }}>
                <span className="aw-project-calendar__item-dot" data-event="true"/>
                <span><strong>{calendarEvent.title}</strong><small>{new Date(calendarEvent.start).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}{calendarEvent.readOnly ? " · Read-only" : ""}</small></span>
              </button>
            ))}
            {!ticketsForDay(selectedDay).length && !eventsForDay(selectedDay).length ? <p>No work scheduled for this date.</p> : null}
          </div>
        </Drawer>
      ) : null}

      {eventEditor ? (
        <EventEditor
          event={eventEditor.event}
          draft={eventEditor.draft}
          projects={projects}
          canSave={Boolean(eventEditor.event ? actions.updateEvent && !eventEditor.event.readOnly : actions.createEvent)}
          canDelete={Boolean(actions.deleteEvent && !eventEditor.event?.readOnly)}
          onClose={() => setEventEditor(null)}
          onSave={async (input) => {
            if (eventEditor.event) await actions.updateEvent?.(eventEditor.event.id, input);
            else await actions.createEvent?.(input);
          }}
          onDelete={eventEditor.event && actions.deleteEvent && !eventEditor.event.readOnly ? async () => { await actions.deleteEvent?.(eventEditor.event!.id); } : undefined}
        />
      ) : null}
    </section>
  );
}
