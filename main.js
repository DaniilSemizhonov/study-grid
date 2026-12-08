"use strict";

const { ItemView, Modal, Notice, Plugin, PluginSettingTab } = require("obsidian");

const VIEW = "study-grid";
const ICON = "graduation-cap";
const MINUTE = 60_000;
const DEFAULT_SUBJECT_COLOR = "#7c5cfa";
const SUBJECT_COLORS = [
  ["Красный", "#ef6461"],
  ["Оранжевый", "#ffa657"],
  ["Жёлтый", "#eac54f"],
  ["Зелёный", "#54b878"],
  ["Бирюзовый", "#39b8b0"],
  ["Синий", "#5794f2"],
  ["Фиолетовый", DEFAULT_SUBJECT_COLOR],
  ["Розовый", "#df73ad"],
];
const ROLLING_PERIODS = [
  { id: "rolling", label: "Последние 365 дней", days: 365 },
  { id: "week", label: "Последние 7 дней", days: 7 },
  { id: "month", label: "Последние 30 дней", days: 30 },
];
const SEMESTERS = [
  { id: "autumn", label: "Осенний семестр" },
  { id: "spring", label: "Весенний семестр" },
];
const LEVELS = ["Нет занятий", "Меньше 30 мин", "30–59 мин", "1–2 ч", "2 ч и больше"];
const MONTHS = ["Янв", "Фев", "Мар", "Апр", "Май", "Июн", "Июл", "Авг", "Сен", "Окт", "Ноя", "Дек"];
const WEEKDAYS = ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"];
const ARROW_OFFSETS = {
  strip: { ArrowLeft: -1, ArrowRight: 1 },
  calendar: { ArrowUp: -7, ArrowDown: 7, ArrowLeft: -1, ArrowRight: 1 },
  heatmap: { ArrowUp: -1, ArrowDown: 1, ArrowLeft: -7, ArrowRight: 7 },
};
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

function subjectColor(value) {
  return typeof value === "string" && /^#[\da-f]{6}$/i.test(value) ? value : null;
}

function parseDay(value) {
  if (typeof value !== "string" || !/^[1-9]\d{3}-\d{2}-\d{2}$/.test(value)) return null;
  const date = new Date(`${value}T00:00:00`);
  return dayKey(date) === value ? date : null;
}

function semesterRange(semester) {
  const first = parseDay(semester?.start);
  const last = parseDay(semester?.end);
  return first && last && first <= last ? { first, last } : null;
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

function subjectColorPicker(fieldset, initialColor) {
  const presets = fieldset.createDiv({
    cls: "sg-color-presets", attr: { role: "group", "aria-label": "Готовые цвета" },
  });
  const swatches = SUBJECT_COLORS.map(([name, value]) => {
    const swatch = button(presets, "", () => selectColor(value), "sg-color-swatch");
    swatch.setAttribute("aria-label", name);
    swatch.title = `${name} (${value})`;
    swatch.style.setProperty("--sg-swatch", value);
    return swatch;
  });
  const channels = fieldset.createDiv({ cls: "sg-color-channels" });
  const sliders = ["Красный", "Зелёный", "Синий"].map(name => {
    const label = channels.createEl("label", { text: name });
    const slider = label.createEl("input", { attr: { type: "range", min: "0", max: "255" } });
    slider.addEventListener("input", () => selectColor(`#${sliders.map(channel =>
      Number(channel.value).toString(16).padStart(2, "0")).join("")}`));
    return slider;
  });
  const custom = fieldset.createDiv({ cls: "sg-color-custom" });
  const hex = custom.createEl("label", { text: "HEX" }).createEl("input", {
    attr: {
      type: "text", required: "", maxlength: "7", pattern: "#[0-9A-Fa-f]{6}",
      title: "Цвет в формате #RRGGBB, например #7c5cfa", spellcheck: "false",
    },
  });
  const preview = custom.createSpan({ cls: "sg-color-preview", attr: { "aria-hidden": "true" } });

  function updatePreview(value) {
    preview.style.setProperty("--sg-swatch", value);
    sliders.forEach((slider, index) => {
      const offset = 1 + index * 2;
      const start = value.slice(0, offset);
      const end = value.slice(offset + 2);
      slider.value = parseInt(value.slice(offset, offset + 2), 16);
      slider.style.setProperty("--sg-channel-gradient", `linear-gradient(to right, ${start}00${end}, ${start}ff${end})`);
    });
    swatches.forEach((swatch, index) => {
      swatch.setAttribute("aria-pressed", String(SUBJECT_COLORS[index][1] === value));
    });
  }

  function selectColor(value) {
    hex.value = value;
    updatePreview(value);
  }

  hex.addEventListener("input", () => {
    const value = subjectColor(hex.value);
    if (value) updatePreview(value.toLowerCase());
  });
  selectColor(initialColor.toLowerCase());
  return hex;
}

class SubjectModal extends Modal {
  constructor(plugin, subject, onSaved) {
    super(plugin.app);
    this.plugin = plugin;
    this.subject = subject;
    this.onSaved = onSaved;
  }

  onOpen() {
    this.setTitle(this.subject ? "Редактировать предмет" : "Новый предмет");
    const form = this.contentEl.createEl("form", { cls: "sg-form" });
    const input = form.createEl("label", { text: "Название" }).createEl("input", {
      attr: { type: "text", maxlength: "60", required: "", placeholder: "Например, начертательная геометрия" },
    });
    input.value = this.subject?.name ?? "";
    const savedColor = subjectColor(this.subject?.color);
    const colorToggle = form.createEl("label", { cls: "sg-color-toggle" });
    const useColor = colorToggle.createEl("input", { attr: { type: "checkbox" } });
    colorToggle.createSpan({ text: "Использовать цвет фона таймера" });
    useColor.checked = !this.subject || Boolean(savedColor);
    const palette = form.createEl("fieldset", { cls: "sg-color-picker" });
    palette.createEl("legend", { text: "Цвет предмета" });
    const color = subjectColorPicker(palette, savedColor ?? DEFAULT_SUBJECT_COLOR);
    palette.disabled = !useColor.checked;
    useColor.addEventListener("change", () => { palette.disabled = !useColor.checked; });

    const actions = form.createDiv({ cls: "sg-actions" });
    actions.createEl("button", {
      text: this.subject ? "Сохранить" : "Добавить",
      cls: "mod-cta", attr: { type: "submit" },
    });
    if (this.subject) {
      button(actions, this.subject.archived ? "Вернуть из архива" : "Архивировать", async () => {
        if (await this.plugin.setArchived(this.subject.id, !this.subject.archived)) this.saved();
      });
    }
    form.addEventListener("submit", async event => {
      event.preventDefault();
      const selectedColor = useColor.checked ? color.value.toLowerCase() : null;
      if (await this.plugin.saveSubject(input.value.trim(), this.subject?.id, selectedColor)) this.saved();
    });
    input.focus();
  }

  saved() {
    this.close();
    this.onSaved();
  }

  onClose() {
    this.contentEl.empty();
  }
}

class StudySettings extends PluginSettingTab {
  constructor(plugin) {
    super(plugin.app, plugin);
    this.plugin = plugin;
  }

  display() {
    const { containerEl, plugin } = this;
    containerEl.empty();
    const root = containerEl.createDiv({ cls: "sg-settings" });
    const subjectSection = root.createEl("section", { cls: "sg-settings-section" });
    const subjectHeader = subjectSection.createDiv({ cls: "sg-settings-header sg-settings-row" });
    subjectHeader.createEl("h3", { text: "Предметы" });
    const subjects = subjectSection.createDiv({ cls: "sg-settings-list" });
    const renderSubjects = () => {
      subjects.empty();
      for (const subject of plugin.state.subjects) {
        const row = subjects.createDiv({ cls: "sg-settings-card sg-settings-row" });
        const info = row.createDiv({ cls: "sg-settings-subject" });
        const name = info.createDiv({ text: subject.name });
        const color = subjectColor(subject.color);
        if (color) {
          const swatch = name.createSpan({
            cls: "sg-subject-swatch", attr: { title: `Цвет предмета: ${color}` },
          });
          swatch.style.backgroundColor = color;
        }
        if (subject.archived) info.createDiv({ cls: "sg-settings-note", text: "В архиве" });
        const edit = button(row, "Изменить", () => new SubjectModal(plugin, subject, renderSubjects).open());
        edit.setAttribute("aria-label", `Изменить предмет «${subject.name}»`);
      }
    };
    button(subjectHeader, "Добавить предмет", () => new SubjectModal(plugin, null, renderSubjects).open(), "mod-cta");
    renderSubjects();

    const semesterSection = root.createEl("section", { cls: "sg-settings-section" });
    const semesterHeader = semesterSection.createDiv({ cls: "sg-settings-header" });
    semesterHeader.createEl("h3", { text: "Семестры" });
    semesterHeader.createEl("p", {
      cls: "sg-settings-note",
      text: "Укажи даты начала и окончания включительно. Чтобы убрать семестр из меню «Активность», очисти обе даты и сохрани.",
    });
    for (const { id, label } of SEMESTERS) {
      const saved = plugin.state.semesters?.[id];
      const form = semesterSection.createEl("form", { cls: "sg-settings-card sg-semester-form" });
      form.createEl("h4", { text: label });
      const actions = form.createDiv({ cls: "sg-semester-actions" });
      const fields = actions.createDiv({ cls: "sg-semester-fields" });
      const start = fields.createEl("label", { text: "Начало" }).createEl("input", { attr: { type: "date" } });
      const end = fields.createEl("label", { text: "Окончание" }).createEl("input", { attr: { type: "date" } });
      start.value = saved?.start ?? "";
      end.value = saved?.end ?? "";
      actions.createEl("button", {
        text: "Сохранить", attr: { type: "submit", "aria-label": `Сохранить: ${label.toLowerCase()}` },
      });
      form.addEventListener("submit", async event => {
        event.preventDefault();
        if (await plugin.saveSemester(id, start.value, end.value)) new Notice(`${label}: настройки сохранены.`);
      });
    }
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
  getIcon() { return ICON; }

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

    const timerCard = page.createDiv({ cls: "sg-card sg-timer" });
    const timer = state.timer;
    const timerSubject = timer && state.subjects.find(subject => subject.id === timer.subjectId);
    const color = subjectColor(timerSubject?.color);
    if (color) timerCard.style.setProperty("--sg-timer-tint", `${color}33`);
    timerCard.createEl("div", {
      text: timer ? (timer.runningSince === null ? "На паузе" : "Идёт занятие") : "Таймер",
      cls: "sg-kicker",
    });
    this.clockEl = timerCard.createEl("div", { cls: "sg-clock", attr: { role: "timer" } });
    this.updateClock(Date.now());

    const actions = timerCard.createDiv({ cls: "sg-actions" });
    if (timer) {
      timerCard.createEl("p", { cls: "sg-current", text: timerSubject?.name ?? "Предмет" });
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
        actions.createEl("p", {
          cls: "sg-muted", text: "Добавь предмет или верни его из архива в настройках Study Grid.",
        });
      }
    }

    this.statsCard = page.createDiv({ cls: "sg-card sg-stats" });
    this.renderStats(scrolledTo);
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
    const periods = new Map(ROLLING_PERIODS.map(({ id, label, days }) => [
      id, { label, first: shiftDay(today, 1 - days), last: today },
    ]));
    for (const { id, label } of SEMESTERS) {
      const range = semesterRange(state.semesters?.[id]);
      if (range) periods.set(id, { label, first: range.first, last: range.last > today ? today : range.last });
    }
    for (const y of [...years].sort((a, b) => b - a)) {
      periods.set(String(y), { label: String(y), first: new Date(y, 0, 1), last: new Date(y, 11, 31) });
    }
    if (!periods.has(this.period)) {
      this.period = "rolling";
      this.selectedDay = null;
      this.activeCell = null;
      scrollLeft = undefined;
    }
    const { first, last } = periods.get(this.period);
    const lastAvailable = last > today ? today : last;
    this.renderedDay = dayKey(today);
    this.renderedMinute = Math.floor(now / MINUTE);
    this.days = first <= lastAvailable ? totalsByDay(state, now, first, lastAvailable) : new Map();
    this.cells = new Map();
    this.scroll = null;

    const card = this.statsCard;
    const periodHadFocus = card.querySelector("select") === card.ownerDocument.activeElement;
    card.empty();
    const header = card.createDiv({ cls: "sg-header" });
    header.createEl("h3", { text: "Активность" });
    const select = header.createEl("select", { attr: { "aria-label": "Период активности" } });
    for (const [id, { label }] of periods) {
      select.createEl("option", { text: label, attr: { value: id } });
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
    if (first > today) {
      card.createEl("p", {
        cls: "sg-muted sg-period-total", text: `Период начнётся ${DATE_LABEL.format(first)}.`,
      });
      if (periodHadFocus) select.focus({ preventScroll: true });
      return;
    }

    const defaultKey = dayKey(lastAvailable);
    const focusKey = this.activeCell ?? this.selectedDay ?? defaultKey;
    this.renderCalendar(card, first, last, today);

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
    if (this.scroll) {
      const selectedCell = this.cells.get(this.selectedDay);
      const rightEdge = selectedCell.getBoundingClientRect().right - this.scroll.getBoundingClientRect().left;
      this.scroll.scrollLeft = scrollLeft ?? rightEdge - this.scroll.clientWidth + 8;
    }
  }

  renderCalendar(card, first, last, today) {
    const weeks = makeCalendar(first, last, today);
    if (last <= shiftDay(first, 34)) {
      const strip = last <= shiftDay(first, 6);
      const layout = strip ? "strip" : "calendar";
      const chart = card.createDiv({
        cls: `sg-compact-calendar sg-compact-${layout}`,
        attr: { role: "group", "aria-label": "Календарь занятий" },
      });
      const days = weeks.flatMap(week => week.days);
      if (strip) {
        const dates = days.filter(Boolean);
        chart.style.setProperty("--sg-columns", dates.length);
        for (const date of dates) this.addCalendarDay(chart, date, layout, first);
      } else {
        for (const text of WEEKDAYS) {
          chart.createSpan({ text, cls: "sg-compact-caption", attr: { "aria-hidden": "true" } });
        }
        for (const date of days) this.addCalendarDay(chart, date, layout, first);
      }
      return;
    }

    this.scroll = card.createDiv({
      cls: "sg-scroll", attr: { role: "group", "aria-label": "Календарь занятий" },
    });
    const chart = this.scroll.createDiv({ cls: "sg-chart" });
    const weekdays = chart.createDiv({ cls: "sg-week sg-weekdays", attr: { "aria-hidden": "true" } });
    weekdays.createSpan();
    WEEKDAYS.forEach((text, index) => weekdays.createSpan({ text: index < 5 && index % 2 === 0 ? text : "" }));
    for (const { label, days } of weeks) {
      const column = chart.createDiv({ cls: "sg-week" });
      column.createSpan({ text: label, cls: "sg-month" });
      for (const date of days) this.addCalendarDay(column, date, "heatmap");
    }
  }

  addCalendarDay(parent, date, layout, first) {
    if (!date) {
      parent.createSpan({ cls: "sg-cell-placeholder", attr: { "aria-hidden": "true" } });
      return;
    }
    const key = dayKey(date);
    const ms = this.days.get(key)?.total ?? 0;
    const description = `${DATE_LABEL.format(date)} · ${ms ? duration(ms) : "нет занятий"}`;
    const cell = button(parent, "", () => this.selectDay(key), `sg-cell sg-level-${level(ms)}`);
    cell.title = description;
    cell.setAttribute("aria-label", description);
    cell.setAttribute("aria-pressed", "false");
    cell.tabIndex = -1;
    cell.addEventListener("focus", () => this.setActiveCell(key));
    cell.addEventListener("keydown", event => this.moveFocus(event, date, layout));
    this.cells.set(key, cell);

    if (layout !== "heatmap") {
      if (layout === "strip") {
        cell.createSpan({ text: WEEKDAYS[(date.getDay() + 6) % 7], cls: "sg-compact-caption" });
      }
      const day = date.getDate();
      const showMonth = +date === +first || day === 1;
      cell.createSpan({ text: String(day), cls: "sg-compact-number" });
      cell.createSpan({ text: showMonth ? MONTHS[date.getMonth()] : "", cls: "sg-compact-caption sg-compact-month" });
      cell.createSpan({ cls: "sg-compact-mark", attr: { "aria-hidden": "true" } });
    }
  }

  setActiveCell(key) {
    const previous = this.cells.get(this.activeCell);
    if (previous) previous.tabIndex = -1;
    this.cells.get(key).tabIndex = 0;
    this.activeCell = key;
  }

  moveFocus(event, date, layout) {
    const offsets = ARROW_OFFSETS[layout];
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
    this.state = { subjects: [], sessions: [], timer: null, lastSubject: null, semesters: {}, ...saved };
    this.pending = Promise.resolve();
    this.registerView(VIEW, leaf => new StudyView(leaf, this));
    this.addSettingTab(new StudySettings(this));
    this.addRibbonIcon(ICON, "Открыть Study Grid", () => this.openPanel());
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

  saveSubject(name, id, color) {
    if (!name || name.length > 60) {
      new Notice("Название предмета должно содержать от 1 до 60 символов.");
      return Promise.resolve(false);
    }
    const appearance = { name, color: subjectColor(color) };
    return this.change(state => {
      if (state.subjects.some(subject => subject.id !== id && subject.name.toLowerCase() === name.toLowerCase())) {
        new Notice("Предмет с таким названием уже есть.");
        return null;
      }
      const subjects = id
        ? state.subjects.map(subject => subject.id === id ? { ...subject, ...appearance } : subject)
        : [...state.subjects, {
          id: Array.from(globalThis.crypto.getRandomValues(new Uint8Array(16)),
            byte => byte.toString(16).padStart(2, "0")).join(""),
          ...appearance, archived: false,
        }];
      return { ...state, subjects };
    });
  }

  saveSemester(id, start, end) {
    const clearing = !start && !end;
    if (!clearing && !semesterRange({ start, end })) {
      new Notice("Укажи обе даты. Дата окончания должна быть не раньше даты начала.");
      return Promise.resolve(false);
    }
    return this.change(state => {
      const semesters = { ...state.semesters };
      if (clearing) delete semesters[id];
      else semesters[id] = { start, end };
      return { ...state, semesters };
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
