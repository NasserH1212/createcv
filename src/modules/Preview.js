/**
 * preview.js — Live Resume Preview Renderer
 *
 * Reads collected data and updates the resume preview DOM.
 * Completely decoupled from form logic — only knows about preview elements.
 * All user content goes through escapeHtml() before touching innerHTML.
 */

"use strict"

import { escapeHtml, safeHttpUrl, splitComma, $id } from "./Utils.js"
import { currentLang, t }                         from "./I18n.js"
import { normalizeDigits }                        from "./Schema.js"

// ─── Preview element references ───────────────────────────────────────────────
// Cached once — these elements never change between renders.

const pv = {
  name:           () => $id("cvName"),
  role:           () => $id("cvRole"),
  contact:        () => $id("cvContact"),
  summary:        () => $id("cvSummary"),
  skills:         () => $id("cvSkills"),
  languages:      () => $id("cvLanguages"),
  education:      () => $id("cvEducation"),
  experience:     () => $id("cvExperience"),
  projects:       () => $id("cvProjects"),
  certifications: () => $id("cvCertifications"),
}

// ─── Section visibility ───────────────────────────────────────────────────────

function showSection(sectionId) {
  $id(sectionId)?.classList.remove("empty-section")
}
function hideSection(sectionId) {
  $id(sectionId)?.classList.add("empty-section")
}

// ─── Resume item builder ──────────────────────────────────────────────────────

/**
 * Creates a standard resume item element with a head row and optional description.
 */
function makeResumeItem({ titleLine, subLine, dateText, desc }) {
  const div = document.createElement("div")
  div.className = "resume-item"

  const head = document.createElement("div")
  head.className = "resume-item-head"

  const left = document.createElement("div")

  if (titleLine) {
    const t = document.createElement("div")
    t.className   = "resume-item-title"
    t.textContent = titleLine
    left.appendChild(t)
  }
  if (subLine) {
    const s = document.createElement("div")
    s.className   = "resume-item-sub"
    s.textContent = subLine
    left.appendChild(s)
  }
  head.appendChild(left)

  if (dateText) {
    const d = document.createElement("div")
    d.className   = "resume-item-date"
    d.textContent = dateText
    head.appendChild(d)
  }

  div.appendChild(head)

  if (desc) {
    const p = document.createElement("div")
    p.className = "resume-item-desc"
    // Preserve newlines from textarea — convert \n to <br>
    // escapeHtml first, then restore linebreaks safely
    p.innerHTML = escapeHtml(desc).replace(/\n/g, "<br>")
    div.appendChild(p)
  }

  return div
}

// ─── Section renderers ────────────────────────────────────────────────────────

export function renderEducationPreview(data) {
  const container = pv.education()
  if (!container) return
  container.innerHTML = ""

  const valid = data.filter(e => e.degree || e.university)
  if (!valid.length) { hideSection("educationSection"); return }
  showSection("educationSection")

  const presentText = currentLang === "ar" ? "حتى الآن" : "Present"
  valid.forEach(item => {
    const endText = item.current ? presentText : item.end
    const date    = [item.start, endText].filter(Boolean).join(" – ")
    container.appendChild(makeResumeItem({
      titleLine: item.degree,
      subLine:   item.university,
      dateText:  date,
      desc:      item.gpa ? `${currentLang === "ar" ? "المعدل" : "GPA"}: ${item.gpa}` : "",
    }))
  })
}

export function renderExperiencePreview(data) {
  const container = pv.experience()
  if (!container) return
  container.innerHTML = ""

  const valid = data.filter(e => e.title || e.company)
  if (!valid.length) { hideSection("experienceSection"); return }
  showSection("experienceSection")

  const presentText = currentLang === "ar" ? "حتى الآن" : "Present"
  valid.forEach(item => {
    const endText = item.current ? presentText : item.end
    const date    = [item.start, endText].filter(Boolean).join(" – ")
    container.appendChild(makeResumeItem({
      titleLine: item.title,
      subLine:   item.company,
      dateText:  date,
      desc:      item.desc,
    }))
  })
}

export function renderProjectsPreview(data) {
  const container = pv.projects()
  if (!container) return
  container.innerHTML = ""

  const valid = data.filter(p => p.name)
  if (!valid.length) { hideSection("projectsSection"); return }
  showSection("projectsSection")

  valid.forEach(item => {
    const div = document.createElement("div")
    div.className = "resume-item"

    const title = document.createElement("div")
    title.className = "resume-item-title"

    const projectUrl = safeHttpUrl(item.url)
    if (projectUrl) {
      const a = document.createElement("a")
      a.href   = projectUrl
      a.target = "_blank"
      a.rel    = "noopener noreferrer"
      a.textContent = item.name
      title.appendChild(a)
    } else {
      title.textContent = item.name
    }
    div.appendChild(title)

    if (item.desc) {
      const desc = document.createElement("div")
      desc.className = "resume-item-desc"
      desc.innerHTML = escapeHtml(item.desc).replace(/\n/g, "<br>")
      div.appendChild(desc)
    }

    container.appendChild(div)
  })
}

export function renderCertificationsPreview(data) {
  const container = pv.certifications()
  if (!container) return
  container.innerHTML = ""

  const valid = data.filter(c => c.name)
  if (!valid.length) { hideSection("certificationsSection"); return }
  showSection("certificationsSection")

  valid.forEach(item => {
    container.appendChild(makeResumeItem({
      titleLine: item.name,
      subLine:   item.issuer,
      dateText:  item.date,
    }))
  })
}

export function renderTagsPreview(containerId, sectionId, list) {
  const container = $id(containerId)
  if (!container) return
  container.innerHTML = ""

  if (!list.length) { hideSection(sectionId); return }
  showSection(sectionId)

  list.forEach(item => {
    const tag = document.createElement("div")
    tag.className   = "tag"
    tag.setAttribute("role", "listitem") // parent has role="list"
    tag.textContent = item
    container.appendChild(tag)
  })
}

export function renderLanguagesPreview(data) {
  const container = pv.languages()
  if (!container) return
  container.innerHTML = ""

  const valid = data.filter(l => l.language)
  if (!valid.length) { hideSection("languagesSection"); return }
  showSection("languagesSection")

  const tr = t()
  valid.forEach(item => {
    const tag = document.createElement("div")
    tag.className   = "tag"
    tag.setAttribute("role", "listitem")
    const langName  = tr.languageNames?.[item.language] ?? item.language
    const levelName = tr.levelNames?.[item.level] ?? item.level
    tag.textContent = `${langName} — ${levelName}`
    container.appendChild(tag)
  })
}

// ─── Contact row ──────────────────────────────────────────────────────────────

/**
 * Builds the safe link (or null) for a typed contact entry.
 * Every href goes through validation — never raw user text.
 */
function contactHref(type, value) {
  if (type === "email") {
    return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/u.test(value) ? `mailto:${value}` : null
  }
  if (type === "phone") {
    const digits = normalizeDigits(value).replace(/[^\d+]/g, "")
    return digits.replace(/\D/g, "").length >= 7 ? `tel:${digits}` : null
  }
  if (type === "url") {
    return safeHttpUrl(value)
  }
  return null
}

/**
 * Renders the contact row from typed entries [{ type, value }].
 * Email, phone, and profile URLs become real links so the printed
 * PDF and screen readers can act on them.
 */
export function renderContact(entries) {
  const container = pv.contact()
  if (!container) return
  container.innerHTML = ""

  const items = entries.filter(entry => entry && entry.value)
  items.forEach((entry, i) => {
    const span = document.createElement("span")
    span.className = "cv-contact-item"
    span.setAttribute("role", "listitem") // parent has role="list"

    const href = contactHref(entry.type, entry.value)
    if (href) {
      const a = document.createElement("a")
      a.href = href
      a.textContent = entry.value
      if (entry.type === "url") {
        a.target = "_blank"
        a.rel = "noopener noreferrer"
      }
      span.appendChild(a)
    } else {
      span.textContent = entry.value
    }
    container.appendChild(span)

    if (i < items.length - 1) {
      const dot = document.createElement("span")
      dot.className   = "cv-contact-sep"
      dot.textContent = "•"
      dot.setAttribute("aria-hidden", "true")
      container.appendChild(dot)
    }
  })
}

// ─── Full preview update ──────────────────────────────────────────────────────

// Cheap per-section memo: skip DOM reconstruction for sections whose data
// did not change since the previous render (typing in one field no longer
// rebuilds every section).
const sectionCache = new Map()

function changed(key, value) {
  const serialized = JSON.stringify(value) ?? ""
  if (sectionCache.get(key) === serialized) return false
  sectionCache.set(key, serialized)
  return true
}

/** Clears the memo so the next render rebuilds everything (language switch). */
export function invalidatePreviewCache() {
  sectionCache.clear()
}

/**
 * Renders the complete live preview from collected form data.
 * @param {object} formState — the current form data snapshot
 */
export function renderFullPreview(formState) {
  const isAr = currentLang === "ar"
  const {
    name, role, email, phone, location, linkedin, github,
    summary, skills,
    education, experience, projects, certifications, languages,
  } = formState

  // Header
  const nameEl = pv.name()
  const roleEl = pv.role()
  if (nameEl) nameEl.textContent = name || (isAr ? "اسمك" : "Your Name")
  if (roleEl) roleEl.textContent = role || (isAr ? "المسمى الوظيفي" : "Target Role")

  // Contact bar — typed entries so each value gets the right link kind
  if (changed("contact", [email, phone, location, linkedin, github, isAr])) {
    renderContact([
      { type: "email", value: email },
      { type: "phone", value: phone },
      { type: "text",  value: location },
      { type: "url",   value: linkedin },
      { type: "url",   value: github },
    ])
  }

  // Summary
  const summaryEl      = pv.summary()
  const normalizedSummary = typeof summary === "string" ? summary.trim() : ""
  if (summaryEl) summaryEl.textContent = normalizedSummary
  if (normalizedSummary) showSection("summarySection")
  else hideSection("summarySection")

  // Dynamic sections — rebuilt only when their data changed
  if (changed("education", [education, isAr]))       renderEducationPreview(education)
  if (changed("experience", [experience, isAr]))     renderExperiencePreview(experience)
  if (changed("projects", projects))                 renderProjectsPreview(projects)
  if (changed("certifications", certifications))     renderCertificationsPreview(certifications)
  if (changed("skills", skills))                     renderTagsPreview("cvSkills", "skillsSection", splitComma(skills))
  if (changed("languages", [languages, isAr]))       renderLanguagesPreview(languages)
}
