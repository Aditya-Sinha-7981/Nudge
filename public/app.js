// The browser view. Read-only: tasks are changed in Telegram.
// Task text is only ever set with textContent, never as HTML.
"use strict";

const ZONE = "Asia/Kolkata";
const PRIORITY_RANK = { urgent: 0, high: 1, medium: 2, low: 3 };
const PRIORITY = { urgent: "Urgent", high: "High", medium: "Medium", low: "Low" };
const REPEATS = { daily: "Daily", weekly: "Weekly", monthly: "Monthly" };
const STATUS = { open: "Open", completed: "Completed", cancelled: "Cancelled" };
const EVENTS = {
  created: "Created", modified: "Edited", completed: "Completed", reopened: "Reopened",
  snoozed: "Snoozed", rescheduled: "Rescheduled", cancelled: "Cancelled",
};
const FIELDS = {
  heading: "Heading", description: "Description", priority: "Priority", projectId: "Project",
  dueDate: "Due", remindAt: "Reminder", status: "Status",
};

const $ = (id) => document.getElementById(id);
const state = { tasks: [], today: "", now: 0, sort: { key: "dueDate", dir: 1 }, group: null, open: null };

const dateFormat = new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short" });
const yearFormat = new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", day: "numeric", month: "short", year: "numeric" });
const timeFormat = new Intl.DateTimeFormat("en-GB", {
  timeZone: ZONE, weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit", hour12: true,
});

function formatDate(date) {
  if (!date) return "";
  const value = new Date(`${date}T00:00:00Z`);
  return date.slice(0, 4) === state.today.slice(0, 4) ? dateFormat.format(value) : yearFormat.format(value);
}
const formatTime = (ms) => (ms == null ? "" : timeFormat.format(new Date(ms)));

/** Which summary card a task belongs to. */
function group(task) {
  if (task.status !== "open") return "closed";
  if (!task.dueDate) return "unscheduled";
  if (task.dueDate < state.today) return "overdue";
  return task.dueDate === state.today ? "today" : "upcoming";
}

async function load() {
  $("refresh").disabled = true;
  try {
    const response = await fetch("/api/tasks", { credentials: "same-origin", cache: "no-store" });
    if (response.status === 401) return signedOut();
    if (!response.ok) throw new Error(String(response.status));
    const data = await response.json();
    Object.assign(state, { tasks: data.tasks, today: data.today, now: data.now });
    $("message").hidden = true;
    $("updated").textContent = `Updated ${formatTime(data.now)}`;
    fillProjects();
    render();
  } catch {
    showMessage("Couldn't load your tasks. Check your connection and tap Refresh.");
  } finally {
    $("refresh").disabled = false;
  }
}

function signedOut() {
  document.querySelectorAll("#summary, #filters, .scroll, header form").forEach((el) => (el.hidden = true));
  showMessage("You're signed out. Send /dashboard to Nudge in Telegram and open the link it sends.");
}

function showMessage(text) {
  $("message").textContent = text;
  $("message").hidden = false;
}

function fillProjects() {
  const select = $("project");
  const chosen = select.value;
  const names = [...new Set(state.tasks.map(projectName))].sort((a, b) => a.localeCompare(b));
  select.replaceChildren(new Option("All projects", ""), ...names.map((name) => new Option(name, name)));
  select.value = names.includes(chosen) ? chosen : "";
}

const projectName = (task) => `${task.categoryName} / ${task.projectName}`;

function visible() {
  const search = $("search").value.trim().toLowerCase();
  const status = $("status").value;
  const project = $("project").value;
  const priority = $("priority").value;
  return state.tasks.filter((task) => {
    if (state.group && group(task) !== state.group) return false;
    if (!state.group && status === "open" && task.status !== "open") return false;
    if (!state.group && status === "closed" && task.status === "open") return false;
    if (project && projectName(task) !== project) return false;
    if (priority === "none" ? task.priority : priority && task.priority !== priority) return false;
    if (search && !`${task.heading}\n${task.description ?? ""}`.toLowerCase().includes(search)) return false;
    return true;
  });
}

/** Values to sort by. Empty values always go last. */
function sortValue(task, key) {
  switch (key) {
    case "project": return projectName(task).toLowerCase();
    case "priority": return task.priority ? PRIORITY_RANK[task.priority] : null;
    case "heading": return task.heading.toLowerCase();
    default: return task[key] ?? null;
  }
}

function sorted(tasks) {
  const { key, dir } = state.sort;
  return [...tasks].sort((a, b) => {
    const x = sortValue(a, key);
    const y = sortValue(b, key);
    if (x === y) return b.id - a.id;
    if (x === null) return 1;
    if (y === null) return -1;
    return (x < y ? -1 : 1) * dir;
  });
}

function render() {
  renderSummary();
  const tasks = sorted(visible());
  $("count").textContent = `${tasks.length} ${tasks.length === 1 ? "task" : "tasks"}`;
  document.querySelectorAll("th[data-sort]").forEach((th) => {
    th.setAttribute("aria-sort", th.dataset.sort === state.sort.key ? (state.sort.dir > 0 ? "ascending" : "descending") : "none");
  });

  const rows = [];
  for (const task of tasks) {
    rows.push(taskRow(task));
    if (state.open === task.id) rows.push(detailRow(task));
  }
  if (rows.length === 0) {
    const empty = cell(state.tasks.length === 0 ? "No tasks yet. Add one with /new in Telegram." : "No tasks match.");
    empty.colSpan = 7;
    empty.className = "empty";
    rows.push(row(empty));
  }
  $("rows").replaceChildren(...rows);
}

function renderSummary() {
  const counts = { overdue: 0, today: 0, upcoming: 0, unscheduled: 0, closed: 0 };
  for (const task of state.tasks) counts[group(task)]++;
  const labels = { overdue: "Overdue", today: "Due today", upcoming: "Upcoming", unscheduled: "Unscheduled", closed: "Closed" };
  $("summary").replaceChildren(
    ...Object.entries(labels).map(([key, label]) => {
      const card = document.createElement("button");
      card.type = "button";
      card.className = `card ${key}${state.group === key ? " active" : ""}`;
      card.setAttribute("aria-pressed", String(state.group === key));
      const number = document.createElement("strong");
      number.textContent = counts[key];
      const name = document.createElement("span");
      name.textContent = label;
      card.append(number, name);
      card.addEventListener("click", () => {
        state.group = state.group === key ? null : key;
        render();
      });
      return card;
    }),
  );
}

function taskRow(task) {
  const due = cell(task.dueDate ? formatDate(task.dueDate) : "Unscheduled");
  const g = group(task);
  if (g === "overdue") due.className = "overdue-date";
  if (g === "today") due.className = "today-date";
  const tr = row(
    cell(task.heading),
    cell(projectName(task)),
    due,
    cell(formatTime(task.remindAt)),
    priorityCell(task.priority),
    cell(task.repeats ? REPEATS[task.repeats] : ""),
    cell(task.status === "open" ? "Open" : `${STATUS[task.status]} ${formatTime(task.closedAt)}`, `s-${task.status}`),
  );
  tr.className = `task${task.status === "open" ? "" : " closed"}`;
  tr.tabIndex = 0;
  tr.setAttribute("aria-expanded", String(state.open === task.id));
  const toggle = () => {
    state.open = state.open === task.id ? null : task.id;
    render();
  };
  tr.addEventListener("click", toggle);
  tr.addEventListener("keydown", (event) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      toggle();
    }
  });
  return tr;
}

function detailRow(task) {
  const td = document.createElement("td");
  td.colSpan = 7;
  const description = document.createElement("p");
  description.textContent = task.description || "No description.";
  const history = document.createElement("ol");
  history.append(item("Loading history…"));
  td.append(description, history);
  loadHistory(task.id, history);
  const tr = row(td);
  tr.className = "details";
  return tr;
}

async function loadHistory(id, list) {
  try {
    const response = await fetch(`/api/tasks/${id}/events`, { credentials: "same-origin", cache: "no-store" });
    if (response.status === 401) return signedOut();
    const { events } = await response.json();
    list.replaceChildren(...events.map((event) => item(`${formatTime(event.createdAt)}: ${describeEvent(event)}`)));
  } catch {
    list.replaceChildren(item("Couldn't load the history."));
  }
}

function describeEvent({ type, details }) {
  const changes = Object.entries(details ?? {})
    .filter(([field]) => field !== "status")
    .map(([field, { from, to }]) => `${FIELDS[field] ?? field} ${show(field, from)} → ${show(field, to)}`);
  return [EVENTS[type] ?? type, ...changes].join(", ");
}

function show(field, value) {
  if (value === null || value === undefined || value === "") return "none";
  if (field === "dueDate") return formatDate(value);
  if (field === "remindAt") return formatTime(value);
  if (field === "priority") return PRIORITY[value] ?? value;
  if (field === "projectId") return `#${value}`;
  const text = String(value);
  return text.length > 60 ? `“${text.slice(0, 59)}…”` : `“${text}”`;
}

function priorityCell(priority) {
  const td = document.createElement("td");
  if (priority) {
    const pill = document.createElement("span");
    pill.className = `pill p-${priority}`;
    pill.textContent = PRIORITY[priority];
    td.append(pill);
  }
  return td;
}

function cell(text, className) {
  const td = document.createElement("td");
  td.textContent = text;
  if (className) td.className = className;
  return td;
}

function row(...cells) {
  const tr = document.createElement("tr");
  tr.append(...cells);
  return tr;
}

function item(text) {
  const li = document.createElement("li");
  li.textContent = text;
  return li;
}

document.querySelectorAll("th[data-sort]").forEach((th) => {
  th.tabIndex = 0;
  const sort = () => {
    const { key, dir } = state.sort;
    state.sort = { key: th.dataset.sort, dir: key === th.dataset.sort ? -dir : 1 };
    render();
  };
  th.addEventListener("click", sort);
  th.addEventListener("keydown", (event) => event.key === "Enter" && sort());
});
for (const id of ["search", "status", "project", "priority"]) $(id).addEventListener("input", () => {
  if (id === "status") state.group = null;
  render();
});
$("refresh").addEventListener("click", load);
load();
