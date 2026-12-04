
import { useState } from 'react'
import './App.css'

function App() {
  const [activeTab, setActiveTab] = useState('Overview')
  const [projects, setProjects] = useState([])
  const [projectName, setProjectName] = useState('')
  const [githubUrl, setGithubUrl] = useState('')
  const [showForm, setShowForm] = useState(false)

  const navigation = [
    { name: 'Overview', icon: '◫' },
    { name: 'Projects', icon: '⌘' },
    { name: 'Digital Will', icon: '◇' },
    { name: 'Guardians', icon: '♧' },
    { name: 'Succession', icon: '↗' },
  ]

  const addProject = (e) => {
    e.preventDefault()

    const name = projectName.trim()
    const url = githubUrl.trim()

    if (!name || !url) {
      alert('Please fill in all fields.')
      return
    }

    if (!/^https:\/\/github\.com\/[^/]+\/[^/]+\/?$/.test(url)) {
      alert('Please enter a valid GitHub repository URL.')
      return
    }

    setProjects([
      ...projects,
      {
        id: Date.now(),
        name,
        url,
      },
    ])

    setProjectName('')
    setGithubUrl('')
    setShowForm(false)
  }

  const renderProjects = () => (
    <div className="project-content">
      <div className="project-toolbar">
        <div>
          <h3>Registered Projects</h3>
          <p>Manage your protected open-source projects.</p>
        </div>

        <button
          className="primary-btn"
          onClick={() => setShowForm(!showForm)}
        >
          {showForm ? 'Cancel' : '+ Add Project'}
        </button>
      </div>

      {showForm && (
        <form className="project-form" onSubmit={addProject}>
          <h3>Register a new project</h3>

          <label>Project Name</label>
          <input
            type="text"
            placeholder="Enter project name"
            value={projectName}
            onChange={(e) => setProjectName(e.target.value)}
            required
          />

          <label>GitHub Repository URL</label>
          <input
            type="url"
            placeholder="https://github.com/username/repository"
            value={githubUrl}
            onChange={(e) => setGithubUrl(e.target.value)}
            required
          />

          <button type="submit" className="primary-btn">
            Register Project →
          </button>
        </form>
      )}

      {projects.length === 0 ? (
        <div className="empty-state">
          <div className="empty-icon">⌘</div>
          <h3>No projects registered yet</h3>
          <p>
            Register your first GitHub project to begin its
            digital continuity journey.
          </p>
          {!showForm && (
            <button
              className="primary-btn"
              onClick={() => setShowForm(true)}
            >
              + Register First Project
            </button>
          )}
        </div>
      ) : (
        <div className="registered-projects">
          {projects.map((project) => (
            <div className="registered-card" key={project.id}>
              <div>
                <h3>{project.name}</h3>
                <a href={project.url} target="_blank" rel="noreferrer">
                  {project.url}
                </a>
              </div>
              <span className="tag">REGISTERED</span>
            </div>
          ))}
        </div>
      )}
    </div>
  )

  return (
    <div className="app">
      <aside className="sidebar">
        <div className="brand">
          <div className="brand-icon">A</div>
          <div>
            <h2>AFTERLIFE</h2>
            <span>SUCCESSION PROTOCOL</span>
          </div>
        </div>

        <p className="menu-label">WORKSPACE</p>

        <nav>
          {navigation.map((item) => (
            <button
              key={item.name}
              className={
                activeTab === item.name
                  ? 'nav-item active'
                  : 'nav-item'
              }
              onClick={() => {
                setActiveTab(item.name)
                setShowForm(false)
              }}
            >
              <span>{item.icon}</span>
              {item.name}
            </button>
          ))}
        </nav>

        <div className="sidebar-bottom">
          <div className="status-dot"></div>
          <span>Protocol Status</span>
          <strong>Standby</strong>
          <p>Version 0.2.0 · Local</p>
        </div>
      </aside>

      <main className="main">
        <header className="topbar">
          <div>
            <span className="breadcrumb">WORKSPACE /</span>
            <span className="breadcrumb-current">
              {activeTab.toUpperCase()}
            </span>
          </div>
          <div className="top-status">
            <span className="live-dot"></span>
            SYSTEM INITIALIZED
          </div>
        </header>

        <section className="welcome">
          <div>
            <p className="eyebrow">
              DIGITAL CONTINUITY INFRASTRUCTURE
            </p>
            <h1>
              Nothing should <span>die with its creator.</span>
            </h1>
            <p className="subtitle">
              A succession protocol designed to keep open-source
              projects alive beyond their original maintainers.
            </p>
          </div>
          <div className="hero-symbol">A<span>.</span></div>
        </section>

        <section className="stats">
          <div className="stat-card">
            <span>MONITORED PROJECTS</span>
            <h2>{projects.length.toString().padStart(2, '0')}</h2>
            <p>Registered projects</p>
          </div>

          <div className="stat-card">
            <span>ACTIVE GUARDIANS</span>
            <h2>00</h2>
            <p>Trusted successors</p>
          </div>

          <div className="stat-card">
            <span>DIGITAL WILLS</span>
            <h2>00</h2>
            <p>Continuity plans created</p>
          </div>

          <div className="stat-card">
            <span>SUCCESSIONS</span>
            <h2>00</h2>
            <p>Successful transfers</p>
          </div>
        </section>

        <section className="content-grid">
          <div className="panel project-panel">
            {activeTab === 'Overview' ? (
              <>
                <div className="panel-heading">
                  <div>
                    <p className="eyebrow">YOUR WORKSPACE</p>
                    <h2>Overview</h2>
                  </div>
                  <span className="tag">INITIALIZED</span>
                </div>

                <div className="empty-state">
                  <div className="empty-icon">⌘</div>
                  <h3>Your continuity journey starts here.</h3>
                  <p>
                    Register an open-source project to begin
                    building its succession plan.
                  </p>
                  <button
                    className="primary-btn"
                    onClick={() => setActiveTab('Projects')}
                  >
                    Explore Projects →
                  </button>
                </div>
              </>
            ) : activeTab === 'Projects' ? (
              renderProjects()
            ) : (
              <>
                <div className="panel-heading">
                  <div>
                    <p className="eyebrow">YOUR WORKSPACE</p>
                    <h2>{activeTab}</h2>
                  </div>
                  <span className="tag">IN DEVELOPMENT</span>
                </div>

                <div className="empty-state">
                  <div className="empty-icon">◇</div>
                  <h3>{activeTab} workspace</h3>
                  <p>
                    This module is being prepared for the
                    AFTERLIFE succession protocol.
                  </p>
                </div>
              </>
            )}
          </div>

          <div className="panel activity-panel">
            <p className="eyebrow">PROTOCOL ACTIVITY</p>
            <h2>System timeline</h2>

            <div className="timeline">
              <div className="timeline-item">
                <span className="timeline-dot purple"></span>
                <div>
                  <h4>Workspace initialized</h4>
                  <p>AFTERLIFE environment created</p>
                  <small>INITIALIZED</small>
                </div>
              </div>

              {projects.map((project) => (
                <div className="timeline-item" key={project.id}>
                  <span className="timeline-dot purple"></span>
                  <div>
                    <h4>Project registered</h4>
                    <p>{project.name}</p>
                    <small>JUST NOW</small>
                  </div>
                </div>
              ))}

              <div className="timeline-item">
                <span className="timeline-dot"></span>
                <div>
                  <h4>Heartbeat monitoring</h4>
                  <p>Awaiting monitoring integration</p>
                  <small>PENDING</small>
                </div>
              </div>

              <div className="timeline-item">
                <span className="timeline-dot"></span>
                <div>
                  <h4>Succession protocol</h4>
                  <p>Awaiting digital will configuration</p>
                  <small>PENDING</small>
                </div>
              </div>
            </div>
          </div>
        </section>

        <footer>
          <span>AFTERLIFE © 2026</span>
          <span>BUILT FOR DIGITAL CONTINUITY.</span>
        </footer>
      </main>
    </div>
  )
}

export default App
