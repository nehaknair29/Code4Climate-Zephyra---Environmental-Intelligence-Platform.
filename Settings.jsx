import Sidebar from '../components/Sidebar'
import LocationPicker from '../components/LocationPicker'
import { AlertSettings } from '../components/Alerts'
import { Account } from '../components/AuthGate'
import { languages } from '../i18n/messages'
import { useLanguage } from '../i18n/useLanguage'
import { usePreferences } from '../preferences/usePreferences'

export default function Settings() {
  const { language, setLanguage, t } = useLanguage()
  const { unit, setUnit } = usePreferences()

  return <div className="app-layout">
    <Sidebar />
    <main id="main-content" tabIndex={-1} className="main-content ze-settings-page">
      <h1>{t('Settings')}</h1>
      <Account />
      <div className="ze-preference-card">
        <label>{t('Temperature units')}
          <select value={unit} onChange={event => setUnit(event.target.value)}>
            <option value="C">{t('Celsius')} (°C)</option>
            <option value="F">{t('Fahrenheit')} (°F)</option>
          </select>
        </label>
        <label>{t('Language')}
          <select value={language.code} onChange={event => {
            const chosen = languages.find(option => option.code === event.target.value)
            if (chosen) setLanguage(chosen)
          }}>
            {languages.map(option => <option key={option.code} value={option.code} lang={option.code} dir={option.dir ?? 'ltr'}>
              {option.name}
            </option>)}
          </select>
        </label>
      </div>
      <LocationPicker />
      <AlertSettings />
      <p role="status">{t('Preferences are saved on this device.')}</p>
    </main>
  </div>
}
