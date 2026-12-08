"use strict";

const { ItemView, Modal, Notice, Plugin } = require("obsidian");

const VIEW = "study-grid";
const MINUTE = 60_000;
const LEVELS = ["Нет занятий", "Меньше 30 мин", "30–59 мин", "1–2 ч", "2 ч и больше"];
const MONTHS = ["Янв", "Фев", "Мар", "Апр", "Май", "Июн", "Июл", "Авг", "Сен", "Окт", "Ноя", "Дек"];
const DATE_LABEL = new Intl.DateTimeFormat("ru", {
  weekday: "long", day: "numeric", month: "long", year: "numeric",
});

function midnight(value) {
  const date = new Date(value);
  date.setHours(0, 0, 0, 0);
  return date;
}

function shiftDay(value, amount) {
  const date = midnight(value);
  date.setDate(date.getDate() + amount);
  return date;
}

function dayKey(date) {
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

function duration(ms) {
  if (ms > 0 && ms < MINUTE) return "< 1 мин";
  const minutes = Math.floor(ms / MINUTE);
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (!hours) return `${rest} мин`;
  return rest ? `${hours} ч ${rest} мин` : `${hours} ч`;
}

function clock(ms) {
  const seconds = Math.floor(ms / 1000);
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map(value => String(value).padStart(2, "0")).join(":");
}

function level(ms) {
  if (ms >= 120 * MINUTE) return 4;
  if (ms >= 60 * MINUTE) return 3;
  if (ms >= 30 * MINUTE) return 2;
  return ms > 0 ? 1 : 0;
}

function seal(timer, now) {
  const { runningSince, intervals } = timer;
  if (runningSince === null || now <= runningSince) return intervals;
  return [...intervals, [runningSince, now]];
}

function totalsByDay(state, now, firstDay, lastDay) {
  const totals = new Map();
  const end = +shiftDay(lastDay, 1);
  const sessions = state.timer
    ? [...state.sessions, { ...state.timer, intervals: seal(state.timer, now) }]
    : state.sessions;
  for (const { subjectId, intervals } of sessions) {
    for (const [start, finish] of intervals) {
      let cursor = Math.max(start, +firstDay);
      const stop = Math.min(finish, end);
      while (cursor < stop) {
        const key = dayKey(new Date(cursor));
        const boundary = Math.min(+shiftDay(cursor, 1), stop);
        const day = totals.get(key) ?? { total: 0, subjects: new Map() };
        const elapsed = boundary - cursor;
        day.total += elapsed;
        day.subjects.set(subjectId, (day.subjects.get(subjectId) ?? 0) + elapsed);
        totals.set(key, day);
        cursor = boundary;
      }
    }
  }
  return totals;
}

function makeCalendar(firstDay, lastDay, today) {
  const weeks = [];
  let previousMonth = -1;
  const monday = shiftDay(firstDay, -((firstDay.getDay() + 6) % 7));
  for (let week = monday; week <= lastDay; week = shiftDay(week, 7)) {
    const days = Array.from({ length: 7 }, (_, index) => {
      const date = shiftDay(week, index);
      return date >= firstDay && date <= lastDay ? date : null;
    });
    const first = days.find(Boolean);
    const month = first.getMonth();
    const label = month !== previousMonth ? MONTHS[month] : "";
    previousMonth = month;
    weeks.push({ label, days: days.map(date => date && date <= today ? date : null) });
  }
  if (weeks[1]?.label) weeks[0].label = "";
  return weeks;
}

function button(parent, label, action, cls) {
  const el = parent.createEl("button", { text: label, cls, attr: { type: "button" } });
  el.addEventListener("click", action);
  return el;
}

class SubjectModal extends Modal {
  constructor(plugin, subject) {
    super(plugin.app);
    this.plugin = plugin;
    this.subject = subject;
  }

  onOpen() {
    this.setTitle(this.subject ? "Редактировать предмет" : "Новый предмет");
    const form = this.contentEl.createEl("form", { cls: "sg-form" });
    const input = form.createEl("label", { text: "Название" }).createEl("input", {
      attr: { type: "text", maxlength: "60", required: "", placeholder: "Например, начертательная геометрия" },
    });
    input.value = this.subject?.name ?? "";
    const actions = form.createDiv({ cls: "sg-actions" });
    actions.createEl("button", {
      text: this.subject ? "Сохранить" : "Добавить",
      cls: "mod-cta", attr: { type: "submit" },
    });
    if (this.subject) {
      button(actions, this.subject.archived ? "Вернуть из архива" : "Архивировать", async () => {
        if (await this.plugin.setArchived(this.subject.id, !this.subject.archived)) this.close();
      });
    }
    form.addEventListener("submit", async event => {
      event.preventDefault();
      if (await this.plugin.saveSubject(input.value.trim(), this.subject?.id)) this.close();
    });
    input.focus();
  }

  onClose() {
    this.contentEl.empty();
  }
}

class StudyView extends ItemView {
  constructor(leaf, plugin) {
    super(leaf);
    this.plugin = plugin;
    this.period = "rolling";
    this.selectedDay = null;
  }

  getViewType() { return VIEW; }
  getDisplayText() { return "Учёба"; }
  getIcon() { return "timer"; }

  async onOpen() {
    this.contentEl.addClass("study-grid");
    this.render();
  }

  render() {
    const state = this.plugin.state;
    const scrolledTo = this.scroll?.scrollLeft;
    const root = this.contentEl;
    root.empty();
    const page = root.createDiv({ cls: "sg-page" });
    const header = page.createDiv({ cls: "sg-header" });
    header.createEl("h2", { text: "Учёба" });
    button(header, "+ Предмет", () => new SubjectModal(this.plugin).open());

    const timerCard = page.createDiv({ cls: "sg-card sg-timer" });
    const timer = state.timer;
    const subjectName = state.subjects.find(subject => subject.id === timer?.subjectId)?.name;
    timerCard.createEl("div", {
      text: timer ? (timer.runningSince === null ? "На паузе" : "Идёт занятие") : "Таймер",
      cls: "sg-kicker",
    });
    this.clockEl = timerCard.createEl("div", { cls: "sg-clock", attr: { role: "timer" } });
    this.updateClock(Date.now());

    const actions = timerCard.createDiv({ cls: "sg-actions" });
    if (timer) {
      timerCard.createEl("p", { cls: "sg-current", text: subjectName ?? "Предмет" });
      const paused = timer.runningSince === null;
      button(actions, paused ? "Продолжить" : "Пауза", () => this.plugin.togglePause(), "mod-cta");
      button(actions, "Завершить", () => this.plugin.finish());
    } else {
      const subjects = state.subjects.filter(subject => !subject.archived);
      if (subjects.length) {
        const select = actions.createEl("select", { attr: { "aria-label": "Предмет" } });
        for (const subject of subjects) {
          select.createEl("option", { text: subject.name, attr: { value: subject.id } });
        }
        if (subjects.some(subject => subject.id === state.lastSubject)) select.value = state.lastSubject;
        button(actions, "Начать", () => this.plugin.start(select.value), "mod-cta");
      } else {
        actions.createEl("p", { cls: "sg-muted", text: "Добавь предмет, чтобы начать занятие." });
      }
    }

    this.statsCard = page.createDiv({ cls: "sg-card sg-stats" });
    this.renderStats(scrolledTo);

    if (state.subjects.length) {
      const subjectDetails = page.createEl("details", { cls: "sg-card sg-subjects" });
      subjectDetails.open = this.subjectsOpen ?? false;
      subjectDetails.addEventListener("toggle", () => { this.subjectsOpen = subjectDetails.open; });
      subjectDetails.createEl("summary", { text: "Управление предметами" });
      for (const subject of state.subjects) {
        const row = subjectDetails.createDiv({ cls: "sg-row" });
        row.createSpan({ text: subject.archived ? `${subject.name} · в архиве` : subject.name });
        const edit = button(row, "Изменить", () => new SubjectModal(this.plugin, subject).open());
        edit.setAttribute("aria-label", `Изменить предмет «${subject.name}»`);
      }
    }
  }

  updateClock(now) {
    if (!this.clockEl) return;
    const timer = this.plugin.state.timer;
    const ms = timer ? seal(timer, now).reduce((sum, [from, to]) => sum + to - from, 0) : 0;
    this.clockEl.setText(clock(ms));
  }

  tick(now) {
    this.updateClock(now);
    const today = dayKey(new Date(now));
    const timer = this.plugin.state.timer;
    const minute = Math.floor(now / MINUTE);
    if (today !== this.renderedDay ||
      (timer?.runningSince != null && minute !== this.renderedMinute)) {
      this.renderStats(this.scroll?.scrollLeft, this.cells?.get(this.activeCell) === this.contentEl.ownerDocument.activeElement);
    }
  }

  renderStats(scrollLeft, restoreFocus = false) {
    if (!this.statsCard) return;
    const now = Date.now();
    const today = midnight(now);
    const year = today.getFullYear();
    const state = this.plugin.state;
    const years = new Set([year]);
    for (const session of [...state.sessions, ...(state.timer ? [state.timer] : [])]) {
      for (const [start, end] of session.intervals) {
        for (let y = new Date(start).getFullYear(); y <= new Date(end - 1).getFullYear(); y++) {
          years.add(y);
        }
      }
      if (session.runningSince != null) {
        for (let y = new Date(session.runningSince).getFullYear(); y <= year; y++) years.add(y);
      }
    }
    const selectedYear = Number(this.period);
    const first = this.period === "rolling" ? shiftDay(today, -364) : new Date(selectedYear, 0, 1);
    const last = this.period === "rolling" ? today : new Date(selectedYear, 11, 31);
    const lastAvailable = last > today ? today : last;
    this.renderedDay = dayKey(today);
    this.renderedMinute = Math.floor(now / MINUTE);
    this.days = totalsByDay(state, now, first, lastAvailable);
    this.cells = new Map();

    const card = this.statsCard;
    const periodHadFocus = card.querySelector("select") === card.ownerDocument.activeElement;
    card.empty();
    const header = card.createDiv({ cls: "sg-header" });
    header.createEl("h3", { text: "Активность" });
    const select = header.createEl("select", { attr: { "aria-label": "Период активности" } });
    select.createEl("option", { text: "Последние 365 дней", attr: { value: "rolling" } });
    for (const y of [...years].sort((a, b) => b - a)) {
      select.createEl("option", { text: String(y), attr: { value: String(y) } });
    }
    select.value = this.period;
    select.addEventListener("change", () => {
      this.period = select.value;
      this.selectedDay = null;
      this.activeCell = null;
      this.renderStats(undefined);
      this.statsCard.querySelector("select")?.focus();
    });
    const totalTime = [...this.days.values()].reduce((sum, value) => sum + value.total, 0);
    card.createEl("p", {
      cls: "sg-muted sg-period-total",
      text: `${duration(totalTime)} за период · дней с занятиями: ${this.days.size}`,
    });

    this.scroll = card.createDiv({ cls: "sg-scroll" });
    this.scroll.setAttribute("aria-label", "Календарь занятий");
    const chart = this.scroll.createDiv({ cls: "sg-chart" });
    const weekdays = chart.createDiv({ cls: "sg-week sg-weekdays", attr: { "aria-hidden": "true" } });
    weekdays.createSpan();
    for (const weekday of ["Пн", "", "Ср", "", "Пт", "", ""]) weekdays.createSpan({ text: weekday });

    const defaultKey = dayKey(lastAvailable);
    const focusKey = this.activeCell ?? this.selectedDay ?? defaultKey;
    for (const { label, days } of makeCalendar(first, last, today)) {
      const column = chart.createDiv({ cls: "sg-week" });
      column.createSpan({ text: label, cls: "sg-month" });
      for (const date of days) {
        if (!date) {
          column.createSpan({ cls: "sg-cell-placeholder", attr: { "aria-hidden": "true" } });
          continue;
        }
        const key = dayKey(date);
        const ms = this.days.get(key)?.total ?? 0;
        const description = `${DATE_LABEL.format(date)} · ${ms ? duration(ms) : "нет занятий"}`;
        const cell = button(column, "", () => this.selectDay(key), `sg-cell sg-level-${level(ms)}`);
        cell.title = description;
        cell.setAttribute("aria-label", description);
        cell.setAttribute("aria-pressed", "false");
        cell.tabIndex = key === focusKey ? 0 : -1;
        cell.addEventListener("focus", () => this.setActiveCell(key));
        cell.addEventListener("keydown", event => this.moveFocus(event, date));
        this.cells.set(key, cell);
      }
    }

    const legend = card.createDiv({ cls: "sg-legend" });
    legend.createSpan({ text: "Меньше" });
    LEVELS.forEach((text, index) => legend.createSpan({
      cls: `sg-cell sg-level-${index}`, attr: { title: text },
    }));
    legend.createSpan({ text: "Больше" });
    legend.setAttribute("aria-label", "Насыщенность цвета соответствует времени занятий");

    this.dayDetails = card.createDiv({ cls: "sg-day", attr: { "aria-live": "polite" } });
    this.selectedDay = this.cells.has(this.selectedDay) ? this.selectedDay : defaultKey;
    this.setActiveCell(this.cells.has(focusKey) ? focusKey : defaultKey);
    this.selectDay(this.selectedDay, false);
    if (restoreFocus) this.cells.get(this.activeCell)?.focus({ preventScroll: true });
    if (periodHadFocus) select.focus({ preventScroll: true });
    const selectedCell = this.cells.get(this.selectedDay);
    const rightEdge = selectedCell.getBoundingClientRect().right - this.scroll.getBoundingClientRect().left;
    this.scroll.scrollLeft = scrollLeft ?? rightEdge - this.scroll.clientWidth + 8;
  }

  setActiveCell(key) {
    const previous = this.cells.get(this.activeCell);
    if (previous) previous.tabIndex = -1;
    this.cells.get(key).tabIndex = 0;
    this.activeCell = key;
  }

  moveFocus(event, date) {
    const offsets = { ArrowUp: -1, ArrowDown: 1, ArrowLeft: -7, ArrowRight: 7 };
    if (!Object.hasOwn(offsets, event.key)) return;
    event.preventDefault();
    const key = dayKey(shiftDay(date, offsets[event.key]));
    this.cells.get(key)?.focus();
  }

  selectDay(key, setFocus = true) {
    this.cells.get(this.selectedDay)?.setAttribute("aria-pressed", "false");
    this.selectedDay = key;
    this.cells.get(key)?.setAttribute("aria-pressed", "true");
    if (setFocus) this.setActiveCell(key);

    const root = this.dayDetails;
    const details = this.days.get(key);
    const date = new Date(`${key}T12:00:00`);
    root.empty();
    const header = root.createDiv({ cls: "sg-header" });
    header.createEl("h4", { text: DATE_LABEL.format(date) });
    if (!details) {
      root.createEl("p", { cls: "sg-muted", text: "За этот день занятий нет." });
      return;
    }
    header.createEl("strong", { text: duration(details.total) });
    const names = new Map(this.plugin.state.subjects.map(subject => [subject.id, subject.name]));
    for (const [id, ms] of [...details.subjects].sort((a, b) => b[1] - a[1])) {
      const row = root.createDiv({ cls: "sg-row" });
      row.createSpan({ text: names.get(id) ?? "Предмет" });
      row.createSpan({ text: duration(ms) });
    }
  }
}

module.exports = class StudyGrid extends Plugin {
  async onload() {
    const saved = await this.loadData();
    this.state = { subjects: [], sessions: [], timer: null, lastSubject: null, ...saved };
    this.pending = Promise.resolve();
    this.registerView(VIEW, leaf => new StudyView(leaf, this));
    this.addRibbonIcon("timer", "Открыть Study Grid", () => this.openPanel());
    this.addCommand({ id: "open", name: "Открыть учебный трекер", callback: () => this.openPanel() });
    this.addCommand({
      id: "pause-resume", name: "Пауза или продолжение занятия",
      checkCallback: checking => {
        if (!this.state.timer) return false;
        if (!checking) void this.togglePause();
        return true;
      },
    });
    this.addCommand({
      id: "finish", name: "Завершить занятие",
      checkCallback: checking => {
        if (!this.state.timer) return false;
        if (!checking) void this.finish();
        return true;
      },
    });
    this.registerInterval(window.setInterval(() => {
      const now = Date.now();
      this.forEachView(view => view.tick(now));
    }, 1000));
  }

  async openPanel() {
    try {
      const workspace = this.app.workspace;
      let leaf = workspace.getLeavesOfType(VIEW)[0];
      if (!leaf) {
        leaf = workspace.getLeaf("tab");
        await leaf.setViewState({ type: VIEW, active: true });
      }
      await workspace.revealLeaf(leaf);
    } catch (error) {
      console.error("Study Grid", error);
      new Notice("Не удалось открыть Study Grid.");
    }
  }

  forEachView(callback) {
    for (const { view } of this.app.workspace.getLeavesOfType(VIEW)) {
      if (view instanceof StudyView) callback(view);
    }
  }

  change(update) {
    const pending = this.pending.then(async () => {
      const next = update(this.state);
      if (!next) return false;
      try {
        await this.saveData(next);
      } catch (error) {
        console.error("Study Grid", error);
        new Notice("Не удалось сохранить данные Study Grid. Повтори действие.");
        return false;
      }
      this.state = next;
      this.forEachView(view => view.render());
      return true;
    });
    this.pending = pending.catch(() => {});
    return pending;
  }

  saveSubject(name, id) {
    if (!name || name.length > 60) {
      new Notice("Название предмета должно содержать от 1 до 60 символов.");
      return Promise.resolve(false);
    }
    return this.change(state => {
      if (state.subjects.some(subject => subject.id !== id && subject.name.toLowerCase() === name.toLowerCase())) {
        new Notice("Предмет с таким названием уже есть.");
        return null;
      }
      const subjects = id
        ? state.subjects.map(subject => subject.id === id ? { ...subject, name } : subject)
        : [...state.subjects, {
          id: Array.from(globalThis.crypto.getRandomValues(new Uint8Array(16)),
            byte => byte.toString(16).padStart(2, "0")).join(""),
          name, archived: false,
        }];
      return { ...state, subjects };
    });
  }

  setArchived(id, archived) {
    return this.change(state => {
      if (archived && state.timer?.subjectId === id) {
        new Notice("Сначала заверши занятие по этому предмету.");
        return null;
      }
      return { ...state, subjects: state.subjects.map(subject =>
        subject.id === id ? { ...subject, archived } : subject) };
    });
  }

  start(subjectId) {
    return this.change(state => {
      if (state.timer || !state.subjects.some(subject => subject.id === subjectId && !subject.archived)) {
        return null;
      }
      return {
        ...state, lastSubject: subjectId,
        timer: { subjectId, runningSince: Date.now(), intervals: [] },
      };
    });
  }

  togglePause() {
    return this.change(state => {
      const timer = state.timer;
      if (!timer) return null;
      const now = Date.now();
      const next = timer.runningSince === null
        ? { ...timer, runningSince: Math.max(now, timer.intervals.at(-1)?.[1] ?? now) }
        : { ...timer, intervals: seal(timer, now), runningSince: null };
      return { ...state, timer: next };
    });
  }

  finish() {
    return this.change(state => {
      if (!state.timer) return null;
      const intervals = seal(state.timer, Date.now());
      const sessions = intervals.length
        ? [...state.sessions, { subjectId: state.timer.subjectId, intervals }]
        : state.sessions;
      return { ...state, sessions, timer: null };
    });
  }
};
