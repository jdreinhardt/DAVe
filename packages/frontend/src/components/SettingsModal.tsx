import { useMemo, useState } from 'react';
import {
  X, ArrowUpAZ, ArrowDownAZ, ArrowUp10, ArrowDown01, Sun, Moon, Monitor, List, LayoutGrid, Columns3, Grid, GanttChartSquare,
  AlignLeft, CalendarDays, CalendarClock, CalendarRange,
  BookUser, Calendar, CheckSquare, NotebookPen, ScrollText,
  Info, Eye, EyeOff, ChevronLeft, ChevronRight, Scale,
} from 'lucide-react';
import { useLocation } from 'react-router-dom';
import AboutPane from './AboutPane';
import { cn } from '../lib/utils';
import { useSettings } from '../contexts/Settings';
import { useIsMobile } from '../hooks/useIsMobile';
import { VIEW_NAV_ITEMS, useViewCapabilities, isViewSupported } from '../hooks/useViewNavItems';
import SegmentedControl from './SegmentedControl';
import Switch from './Switch';
import { resolveDateFormat, weekStartForDay } from '../lib/dateFormat';
import { BROWSER_ZONE, zoneLabel } from '../lib/timeZone';
import { TimeZonePicker } from './TimeZonePicker';
import { CONTACT_SORT_OPTIONS, sortDirLabels, sortIsNumeric } from '../lib/contactList';
import type { SortBy, SortDir, ContactSubtitleField, MapService, DarkMode, TaskLayout, NotesView, JournalsView, CalendarTaskDate, CalendarLayerToggle, CalendarDefaultView, WeekStart, TimeFormat, TimeZoneSetting, HomeView, ContactQuickActions } from '../contexts/Settings';

const LAYER_TOGGLE_OPTIONS = [
  { value: 'on'  as CalendarLayerToggle, label: 'On',  icon: <Eye className="h-3.5 w-3.5" /> },
  { value: 'off' as CalendarLayerToggle, label: 'Off', icon: <EyeOff className="h-3.5 w-3.5" /> },
];

// English names to match the rest of the UI; translation is its own piece of work.
const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

interface SettingsModalProps {
  onClose: () => void;
}

type TabId = 'general' | 'contacts' | 'calendar' | 'tasks' | 'notes' | 'journals' | 'about';

const TABS: { id: TabId; label: string; icon: React.ReactNode }[] = [
  { id: 'general',    label: 'General',    icon: <Info className="h-4 w-4" /> },
  { id: 'contacts',   label: 'Contacts',   icon: <BookUser className="h-4 w-4" /> },
  { id: 'calendar',   label: 'Calendar',   icon: <Calendar className="h-4 w-4" /> },
  { id: 'tasks',      label: 'Tasks',      icon: <CheckSquare className="h-4 w-4" /> },
  { id: 'notes',      label: 'Notes',      icon: <NotebookPen className="h-4 w-4" /> },
  { id: 'journals',   label: 'Journals',   icon: <ScrollText className="h-4 w-4" /> },
];

// Kept apart from the settings tabs: pinned to the bottom of the rail on
// desktop, last and set off in the section list on phones.
const ABOUT_TAB: { id: TabId; label: string; icon: React.ReactNode } = {
  id: 'about', label: 'About', icon: <Scale className="h-4 w-4" />,
};

const ALL_TABS = [...TABS, ABOUT_TAB];

/** The section for the view the user is on ("/calendar" → Calendar), else General. */
function tabForPath(pathname: string): TabId {
  const first = pathname.split('/')[1] ?? '';
  return TABS.some((t) => t.id === first) ? (first as TabId) : 'general';
}

// A labelled settings row: label on its own line, the control in a div beneath it
// so every control shares the same left edge regardless of label width.
function SettingRow({ label, htmlFor, children }: { label: string; htmlFor?: string; children: React.ReactNode }) {
  return (
    <div className="space-y-1.5">
      {htmlFor ? (
        <label htmlFor={htmlFor} className="block text-sm font-medium">{label}</label>
      ) : (
        <span className="block text-sm font-medium">{label}</span>
      )}
      <div className="flex items-center gap-2">{children}</div>
    </div>
  );
}

const SELECT_CLASS =
  'flex-1 rounded-md border border-input bg-background px-2 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-ring';

export default function SettingsModal({ onClose }: SettingsModalProps) {
  const { contactSort, updateContactSort, contactSubtitleField, updateContactSubtitleField, mapService, updateMapService, darkMode, updateDarkMode, taskDefaultLayout, updateTaskDefaultLayout, notesDefaultView, updateNotesDefaultView, journalsDefaultView, updateJournalsDefaultView, calendarTaskDate, updateCalendarTaskDate, calendarShowTasks, updateCalendarShowTasks, calendarShowJournals, updateCalendarShowJournals, calendarDefaultView, updateCalendarDefaultView, weekStart, updateWeekStart, timeFormat, updateTimeFormat, timeZone, updateTimeZone, homeView, updateHomeView, contactQuickActions, updateContactQuickActions } =
    useSettings();
  const isMobile = useIsMobile();
  const caps = useViewCapabilities();
  // What each 'Follow the browser' switch resolves to, shown next to it.
  const browserFormat = useMemo(() => resolveDateFormat('auto', 'auto'), []);

  const location = useLocation();
  const [activeTab, setActiveTab] = useState<TabId>(() => tabForPath(location.pathname));
  // Phones show one thing at a time: the list of sections, or one section.
  // It opens on the current view's section; Back goes to the list.
  const [showSectionList, setShowSectionList] = useState(false);
  const activeLabel = ALL_TABS.find((t) => t.id === activeTab)?.label ?? 'Settings';
  const [sortBy, setSortBy] = useState<SortBy>(contactSort.sortBy);
  const [sortDir, setSortDir] = useState<SortDir>(contactSort.sortDir);
  const [subtitleField, setSubtitleField] = useState<ContactSubtitleField>(contactSubtitleField);
  const [mapSvc, setMapSvc] = useState<MapService>(mapService);
  const [dm, setDm] = useState<DarkMode>(darkMode);
  const [taskLayout, setTaskLayout] = useState<TaskLayout>(taskDefaultLayout);
  const [notesView, setNotesView] = useState<NotesView>(notesDefaultView);
  const [journalsView, setJournalsView] = useState<JournalsView>(journalsDefaultView);
  const [taskDate, setTaskDate] = useState<CalendarTaskDate>(calendarTaskDate);
  const [showTasks, setShowTasks] = useState<CalendarLayerToggle>(calendarShowTasks);
  const [showJournals, setShowJournals] = useState<CalendarLayerToggle>(calendarShowJournals);
  const [calView, setCalView] = useState<CalendarDefaultView>(calendarDefaultView);
  const [weekStartDay, setWeekStartDay] = useState<WeekStart>(weekStart);
  const [timeFmt, setTimeFmt] = useState<TimeFormat>(timeFormat);
  const [tz, setTz] = useState<TimeZoneSetting>(timeZone);
  const [home, setHome] = useState<HomeView>(homeView);
  const [quickActions, setQuickActions] = useState<ContactQuickActions>(contactQuickActions);

  // Only offer views the account can actually reach. The saved value stays in the
  // list even if its collections went away, so the select never renders blank.
  const homeOptions = VIEW_NAV_ITEMS.filter(
    (item) => !caps.calsLoaded || isViewSupported(item.to, caps) || item.to.slice(1) === home,
  );

  const handleSave = () => {
    updateContactSort({ sortBy, sortDir });
    updateContactSubtitleField(subtitleField);
    updateMapService(mapSvc);
    updateDarkMode(dm);
    updateTaskDefaultLayout(taskLayout);
    updateNotesDefaultView(notesView);
    updateJournalsDefaultView(journalsView);
    updateCalendarTaskDate(taskDate);
    updateCalendarShowTasks(showTasks);
    updateCalendarShowJournals(showJournals);
    updateCalendarDefaultView(calView);
    updateWeekStart(weekStartDay);
    updateTimeFormat(timeFmt);
    updateTimeZone(tz);
    updateHomeView(home);
    updateContactQuickActions(quickActions);
    onClose();
  };

  const isDirty =
    sortBy !== contactSort.sortBy ||
    sortDir !== contactSort.sortDir ||
    subtitleField !== contactSubtitleField ||
    mapSvc !== mapService ||
    dm !== darkMode ||
    taskLayout !== taskDefaultLayout ||
    notesView !== notesDefaultView ||
    journalsView !== journalsDefaultView ||
    taskDate !== calendarTaskDate ||
    showTasks !== calendarShowTasks ||
    showJournals !== calendarShowJournals ||
    calView !== calendarDefaultView ||
    weekStartDay !== weekStart ||
    timeFmt !== timeFormat ||
    tz !== timeZone ||
    home !== homeView ||
    quickActions !== contactQuickActions;

  const panes = (
    <>
            {activeTab === 'contacts' && (
              <>
                <SettingRow label="Sort order" htmlFor="contact-sort-by">
                  <select
                    id="contact-sort-by"
                    value={sortBy}
                    onChange={(e) => setSortBy(e.target.value as SortBy)}
                    className={SELECT_CLASS}
                  >
                    {CONTACT_SORT_OPTIONS.map(([value, label]) => (
                      <option key={value} value={value}>{label}</option>
                    ))}
                  </select>
                  <button
                    onClick={() => setSortDir('asc')}
                    title={`Ascending (${sortDirLabels(sortBy).asc})`}
                    aria-label="Sort ascending"
                    className={cn(
                      'rounded-md border p-1.5 transition-colors',
                      sortDir === 'asc'
                        ? 'border-primary bg-primary/10 text-primary'
                        : 'border-input bg-background text-muted-foreground hover:bg-muted hover:text-foreground',
                    )}
                  >
                    {sortIsNumeric(sortBy) ? <ArrowDown01 className="h-4 w-4" /> : <ArrowDownAZ className="h-4 w-4" />}
                  </button>
                  <button
                    onClick={() => setSortDir('desc')}
                    title={`Descending (${sortDirLabels(sortBy).desc})`}
                    aria-label="Sort descending"
                    className={cn(
                      'rounded-md border p-1.5 transition-colors',
                      sortDir === 'desc'
                        ? 'border-primary bg-primary/10 text-primary'
                        : 'border-input bg-background text-muted-foreground hover:bg-muted hover:text-foreground',
                    )}
                  >
                    {sortIsNumeric(sortBy) ? <ArrowUp10 className="h-4 w-4" /> : <ArrowUpAZ className="h-4 w-4" />}
                  </button>
                </SettingRow>

                <SettingRow label="Contact subtitle" htmlFor="contact-subtitle-field">
                  <select
                    id="contact-subtitle-field"
                    value={subtitleField}
                    onChange={(e) => setSubtitleField(e.target.value as ContactSubtitleField)}
                    className={SELECT_CLASS}
                  >
                    <option value="">Nothing</option>
                    <option value="nickname">Nickname</option>
                    <option value="email">Email</option>
                    <option value="phone">Phone</option>
                    <option value="organization">Organization</option>
                    <option value="title">Title</option>
                  </select>
                </SettingRow>

                <SettingRow label="Quick actions">
                  <SegmentedControl<ContactQuickActions>
                    value={quickActions}
                    onChange={setQuickActions}
                    options={[
                      { value: 'on',  label: 'On',  icon: <Eye className="h-3.5 w-3.5" /> },
                      { value: 'off', label: 'Off', icon: <EyeOff className="h-3.5 w-3.5" /> },
                    ]}
                  />
                </SettingRow>
                <p className="-mt-2 text-xs text-muted-foreground">
                  Email and Call buttons on a contact row when you point at it.
                </p>
              </>
            )}

            {activeTab === 'calendar' && (
              <>
                <SettingRow label="Default view">
                  <SegmentedControl<CalendarDefaultView>
                    value={calView}
                    onChange={setCalView}
                    options={[
                      { value: 'dayGridMonth', label: 'Month', icon: <CalendarDays className="h-3.5 w-3.5" /> },
                      { value: 'timeGridWeek', label: 'Week',  icon: <CalendarRange className="h-3.5 w-3.5" /> },
                      { value: 'timeGridDay',  label: 'Day',   icon: <CalendarClock className="h-3.5 w-3.5" /> },
                      { value: 'listAgenda',   label: 'Agenda', icon: <List className="h-3.5 w-3.5" /> },
                    ]}
                  />
                </SettingRow>

                <SettingRow label="Map service" htmlFor="map-service">
                  <select
                    id="map-service"
                    value={mapSvc}
                    onChange={(e) => setMapSvc(e.target.value as MapService)}
                    className={SELECT_CLASS}
                  >
                    <option value="osm">OpenStreetMap</option>
                    <option value="google">Google Maps</option>
                    <option value="apple">Apple Maps</option>
                  </select>
                </SettingRow>

                <SettingRow label="Tasks by">
                  <SegmentedControl<CalendarTaskDate>
                    value={taskDate}
                    onChange={setTaskDate}
                    options={[
                      { value: 'due',     label: 'Due',   icon: <CalendarClock className="h-3.5 w-3.5" />, title: 'Position tasks by due date' },
                      { value: 'dtstart', label: 'Start', icon: <CalendarDays className="h-3.5 w-3.5" />, title: 'Position tasks by start date' },
                      { value: 'span',    label: 'Span',  icon: <CalendarRange className="h-3.5 w-3.5" />, title: 'Span tasks from start to due date' },
                    ]}
                  />
                </SettingRow>
              </>
            )}

            {activeTab === 'tasks' && (
              <>
                <SettingRow label="Default view">
                  <SegmentedControl<TaskLayout>
                    value={taskLayout}
                    onChange={setTaskLayout}
                    options={[
                      { value: 'list',    label: 'List',    icon: <List className="h-3.5 w-3.5" /> },
                      { value: 'compact', label: 'Compact', icon: <LayoutGrid className="h-3.5 w-3.5" /> },
                      { value: 'kanban',  label: 'Kanban',  icon: <Columns3 className="h-3.5 w-3.5" /> },
                      { value: 'gantt',   label: 'Gantt',   icon: <GanttChartSquare className="h-3.5 w-3.5" /> },
                    ]}
                  />
                </SettingRow>
                <SettingRow label="Show on calendar">
                  <SegmentedControl<CalendarLayerToggle>
                    value={showTasks}
                    onChange={setShowTasks}
                    options={LAYER_TOGGLE_OPTIONS}
                  />
                </SettingRow>
              </>
            )}

            {activeTab === 'notes' && (
              <SettingRow label="Default view">
                <SegmentedControl<NotesView>
                  value={notesView}
                  onChange={setNotesView}
                  options={[
                    { value: 'list', label: 'List', icon: <List className="h-3.5 w-3.5" /> },
                    { value: 'grid', label: 'Grid', icon: <Grid className="h-3.5 w-3.5" /> },
                  ]}
                />
              </SettingRow>
            )}

            {activeTab === 'journals' && (
              <>
                <SettingRow label="Default view">
                  <SegmentedControl<JournalsView>
                    value={journalsView}
                    onChange={setJournalsView}
                    options={[
                      { value: 'timeline', label: 'Timeline', icon: <AlignLeft className="h-3.5 w-3.5" /> },
                      { value: 'list',     label: 'List',     icon: <List className="h-3.5 w-3.5" /> },
                      { value: 'calendar', label: 'Calendar', icon: <CalendarDays className="h-3.5 w-3.5" /> },
                    ]}
                  />
                </SettingRow>
                <SettingRow label="Show on calendar">
                  <SegmentedControl<CalendarLayerToggle>
                    value={showJournals}
                    onChange={setShowJournals}
                    options={LAYER_TOGGLE_OPTIONS}
                  />
                </SettingRow>
              </>
            )}

            {activeTab === 'general' && (
              <>
                <SettingRow label="Theme">
                  <SegmentedControl<DarkMode>
                    value={dm}
                    onChange={setDm}
                    options={[
                      { value: 'light',  label: 'Light',  icon: <Sun className="h-3.5 w-3.5" /> },
                      { value: 'system', label: 'System', icon: <Monitor className="h-3.5 w-3.5" /> },
                      { value: 'dark',   label: 'Dark',   icon: <Moon className="h-3.5 w-3.5" /> },
                    ]}
                  />
                </SettingRow>

                <SettingRow label="Home page" htmlFor="home-view">
                  <select
                    id="home-view"
                    value={home}
                    onChange={(e) => setHome(e.target.value as HomeView)}
                    className={SELECT_CLASS}
                  >
                    {homeOptions.map((item) => (
                      <option key={item.to} value={item.to.slice(1)}>{item.label}</option>
                    ))}
                  </select>
                </SettingRow>

                <SettingRow label="Week starts on">
                  <div className="flex-1 space-y-2">
                    <Switch
                      id="week-start-auto"
                      checked={weekStartDay === 'auto'}
                      onChange={(on) =>
                        setWeekStartDay(on ? 'auto' : weekStartForDay(browserFormat.firstDay))
                      }
                      label={`Follow the browser (${DAY_NAMES[browserFormat.firstDay]})`}
                    />
                    {weekStartDay !== 'auto' && (
                      <SegmentedControl<WeekStart>
                        value={weekStartDay}
                        onChange={setWeekStartDay}
                        options={[
                          { value: 'saturday', label: 'Saturday' },
                          { value: 'sunday',   label: 'Sunday' },
                          { value: 'monday',   label: 'Monday' },
                        ]}
                      />
                    )}
                  </div>
                </SettingRow>

                <SettingRow label="Time format">
                  <div className="flex-1 space-y-2">
                    <Switch
                      id="time-format-auto"
                      checked={timeFmt === 'auto'}
                      onChange={(on) =>
                        setTimeFmt(on ? 'auto' : browserFormat.hour12 ? '12h' : '24h')
                      }
                      label={`Follow the browser (${browserFormat.hour12 ? '12-hour' : '24-hour'})`}
                    />
                    {timeFmt !== 'auto' && (
                      <SegmentedControl<TimeFormat>
                        value={timeFmt}
                        onChange={setTimeFmt}
                        options={[
                          { value: '12h', label: '12-hour (3:30 PM)' },
                          { value: '24h', label: '24-hour (15:30)' },
                        ]}
                      />
                    )}
                  </div>
                </SettingRow>

                <SettingRow label="Time zone">
                  <div className="flex-1 min-w-0 space-y-2">
                    <Switch
                      id="time-zone-auto"
                      checked={tz === 'auto'}
                      onChange={(on) => setTz(on ? 'auto' : BROWSER_ZONE)}
                      label={`Follow the browser (${zoneLabel(BROWSER_ZONE)})`}
                    />
                    {tz !== 'auto' && (
                      <>
                        <TimeZonePicker
                          value={tz}
                          onChange={setTz}
                          ariaLabel="Time zone"
                          className="w-full rounded-md border border-input bg-background px-2 py-1.5 text-sm"
                        />
                        <p className="text-xs text-muted-foreground">
                          Times show in this zone. Events keep the zone they were created in.
                        </p>
                      </>
                    )}
                  </div>
                </SettingRow>
              </>
            )}
      {activeTab === 'about' && <AboutPane />}
    </>
  );

  const tabButton = (tab: { id: TabId; label: string; icon: React.ReactNode }) => (
    <button
      key={tab.id}
      onClick={() => setActiveTab(tab.id)}
      aria-current={activeTab === tab.id ? 'page' : undefined}
      className={cn(
        'flex w-full items-center gap-2 rounded-md px-3 py-2 text-sm font-medium transition-colors',
        activeTab === tab.id
          ? 'bg-primary/10 text-primary'
          : 'text-muted-foreground hover:bg-muted hover:text-foreground',
      )}
    >
      {tab.icon}
      {tab.label}
    </button>
  );

  const closeButton = (
    <button
      onClick={onClose}
      className="text-muted-foreground hover:text-foreground transition-colors"
      aria-label="Close"
    >
      <X className="h-4 w-4" />
    </button>
  );

  // ── Phone: a full-screen sheet, one level at a time ─────────────────────────
  if (isMobile) {
    const sectionRow = (tab: { id: TabId; label: string; icon: React.ReactNode }) => (
      <button
        key={tab.id}
        onClick={() => {
          setActiveTab(tab.id);
          setShowSectionList(false);
        }}
        className="flex w-full items-center gap-3 px-4 py-3 text-sm text-foreground hover:bg-muted"
      >
        <span className="text-muted-foreground">{tab.icon}</span>
        <span className="flex-1 text-left">{tab.label}</span>
        <ChevronRight className="h-4 w-4 text-muted-foreground" />
      </button>
    );
    return (
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="settings-title"
        className="fixed inset-0 z-50 flex h-dvh flex-col bg-card pt-[env(safe-area-inset-top)]"
      >
        <div className="flex items-center gap-2 border-b border-border px-4 py-3 shrink-0">
          {!showSectionList && (
            <button
              onClick={() => setShowSectionList(true)}
              className="-ml-1 text-muted-foreground hover:text-foreground transition-colors"
              aria-label="All settings"
            >
              <ChevronLeft className="h-5 w-5" />
            </button>
          )}
          <h2 id="settings-title" className="flex-1 text-sm font-semibold">
            {showSectionList ? 'Settings' : activeLabel}
          </h2>
          {closeButton}
        </div>

        {showSectionList ? (
          <nav aria-label="Settings sections" className="flex-1 min-h-0 overflow-y-auto pb-2">
            {/* No top border: the header's own bottom border closes the first row. */}
            <div className="divide-y divide-border border-b border-border">{TABS.map(sectionRow)}</div>
            <div className="mt-6 border-y border-border">{sectionRow(ABOUT_TAB)}</div>
          </nav>
        ) : (
          <div className="flex-1 min-h-0 overflow-y-auto px-4 py-4 space-y-6">{panes}</div>
        )}

        {/* Footer */}
        <div
          className={cn(
            'flex justify-end gap-2 border-t border-border px-4 pt-3 shrink-0',
            // Clear of the home indicator on phones.
            isMobile ? 'pb-[max(0.75rem,env(safe-area-inset-bottom))]' : 'pb-3',
          )}
        >
          <button
            onClick={onClose}
            className="rounded-md border border-input bg-background px-3 py-1.5 text-sm hover:bg-muted"
          >
            Cancel
          </button>
          <button
            onClick={handleSave}
            disabled={!isDirty}
            className={cn(
              'rounded-md px-3 py-1.5 text-sm text-primary-foreground transition-colors',
              isDirty ? 'bg-primary hover:bg-primary/90' : 'bg-primary/40 cursor-not-allowed',
            )}
          >
            Save
          </button>
        </div>
      </div>
    );
  }

  // ── Desktop: a dialog with the section rail on the left ─────────────────────
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="settings-title"
        className="flex flex-col w-full max-w-2xl h-[38rem] max-h-[85vh] mx-4 rounded-lg border border-border bg-card shadow-lg"
      >
        <div className="flex items-center justify-between border-b border-border px-4 py-3 shrink-0">
          <h2 id="settings-title" className="text-sm font-semibold">Settings</h2>
          {closeButton}
        </div>

        <div className="flex-1 min-h-0 flex flex-row">
          <nav aria-label="Settings sections" className="flex w-44 shrink-0 flex-col border-r border-border p-2">
            <div className="flex flex-col gap-0.5">{TABS.map(tabButton)}</div>
            <div className="mt-auto border-t border-border pt-2">{tabButton(ABOUT_TAB)}</div>
          </nav>

          <div className="flex-1 min-w-0 overflow-y-auto px-4 py-4 space-y-6">{panes}</div>
        </div>

        {/* Footer */}
        <div
          className={cn(
            'flex justify-end gap-2 border-t border-border px-4 pt-3 shrink-0',
            // Clear of the home indicator on phones.
            isMobile ? 'pb-[max(0.75rem,env(safe-area-inset-bottom))]' : 'pb-3',
          )}
        >
          <button
            onClick={onClose}
            className="rounded-md border border-input bg-background px-3 py-1.5 text-sm hover:bg-muted"
          >
            Cancel
          </button>
          <button
            onClick={handleSave}
            disabled={!isDirty}
            className={cn(
              'rounded-md px-3 py-1.5 text-sm text-primary-foreground transition-colors',
              isDirty ? 'bg-primary hover:bg-primary/90' : 'bg-primary/40 cursor-not-allowed',
            )}
          >
            Save
          </button>
        </div>
      </div>
    </div>
  );
}
