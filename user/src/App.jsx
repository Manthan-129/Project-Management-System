import React from 'react'
import {Navigate, Routes, Route} from 'react-router-dom'
import { lazy, Suspense, useContext } from 'react'
import { AppContext} from './context/AppContext'
import { ToastContainer } from 'react-toastify'
import LoadingPage from './components/LoadingPage.jsx'

const LandingPage = lazy(() => import('./pages/LandingPage.jsx'))
const SignupPage = lazy(() => import('./pages/AuthPages/SignupPage.jsx'))
const LoginPage = lazy(() => import('./pages/AuthPages/LoginPage.jsx'))
const ForgetPasswordPage = lazy(() => import('./pages/AuthPages/ForgetPassword.jsx'))
const SettingPage = lazy(() => import('./pages/SettingPage.jsx'))
const ProfilePage = lazy(() => import('./components/SettingComponents/ProfilePage.jsx'))
const AccountPage = lazy(() => import('./components/SettingComponents/AccountPage.jsx'))
const PrivacyPage = lazy(() => import('./components/SettingComponents/PrivacyPage.jsx'))
const AppearancePage = lazy(() => import('./components/SettingComponents/AppearancePage.jsx'))
const NotificationPage = lazy(() => import('./components/SettingComponents/NotificationPage.jsx'))
const SecurityPage = lazy(() => import('./components/SettingComponents/SecurityPage.jsx'))
const IntegrationPage = lazy(() => import('./components/SettingComponents/IntegrationPage.jsx'))
const DashboardPage = lazy(() => import('./pages/DashboardPage.jsx'))
const DashboardOverview = lazy(() => import('./components/DashboardComponents/DashboardOverview.jsx'))
const Friends = lazy(() => import('./components/DashboardComponents/Friends.jsx'))
const Invitations = lazy(() => import('./components/DashboardComponents/Invitations.jsx'))
const PullRequests = lazy(() => import('./components/DashboardComponents/PullRequests.jsx'))
const TaskWorkspaceBoard = lazy(() => import('./components/DashboardComponents/TaskWorkspaceBoard.jsx'))
const TeamDetails = lazy(() => import('./components/DashboardComponents/TeamDetails.jsx'))
const Teams = lazy(() => import('./components/DashboardComponents/Teams.jsx'))
const UserProfile = lazy(() => import('./components/DashboardComponents/UserProfile.jsx'))


const ProtectedRoute = ({ children })=>{
  const { ensureAuthenticated } = useContext(AppContext);

  if(!ensureAuthenticated({ showToast: false })){
    return <Navigate to='/login' replace />
  }

  return children;
}

const App = () => {
  return (
    <div className="aurora-app">
      <ToastContainer />
      <Suspense fallback={<LoadingPage />}>
        <Routes>

          <Route path='/' element={<LandingPage />} />
          <Route path='/login' element={<LoginPage />} />
          <Route path='/signup' element={<SignupPage />} />
          <Route path='/forget-password' element={<ForgetPasswordPage />} />

          <Route path='/settings' element={<ProtectedRoute><SettingPage /></ProtectedRoute>} >

            <Route index element={<ProfilePage />} />
            <Route path='account' element={<AccountPage />} />
            <Route path='privacy' element={<PrivacyPage />} />
            <Route path='appearance' element={<AppearancePage />} />
            <Route path='notification' element={<NotificationPage />} />
            <Route path='security' element={<SecurityPage />} />
            <Route path='integration' element={<IntegrationPage />} />

          </Route>

          <Route path='/dashboard' element={<ProtectedRoute><DashboardPage /></ProtectedRoute>}>
            <Route index element={<DashboardOverview />}></Route>
            <Route path='friends' element={<Friends />} />
            <Route path='teams' element={<Teams />} />
            <Route path='teams/:teamId' element={<TeamDetails />} />
            <Route path='tasks-board' element={<TaskWorkspaceBoard />} />
            <Route path='pull-requests' element={<PullRequests />} />
            <Route path='invitations' element={<Invitations />} />
            <Route path='user/:username' element={<UserProfile />} />
          </Route>

        </Routes>
      </Suspense>
    </div>
  )
}

export default App  
