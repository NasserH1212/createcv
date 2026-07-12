/**
 * pdf.js — Text-native PDF export through the browser print dialog.
 *
 * Browsers preserve real text and links when the user chooses "Save as PDF",
 * unlike canvas-based export which flattens the resume into an image.
 */

"use strict"

/**
 * Opens the browser print dialog with only the resume preview visible.
 * The public signature remains compatible with the former PDF exporter.
 *
 * @param {HTMLElement} resumePreviewEl — the #resumePreview element
 * @param {string} filename — suggested PDF filename
 * @returns {Promise<void>}
 */
export async function exportPDF(resumePreviewEl, filename = "CreateCV-Resume.pdf") {
  if (!resumePreviewEl || typeof window === "undefined" || typeof window.print !== "function") {
    throw new Error("Print export is not available")
  }

  const previewPanel = resumePreviewEl.closest?.(".preview-panel")
  const panelHeader = previewPanel?.querySelector?.(".panel-header, .panel-header--minimal")
  const originalTitle = document.title
  const originalPanelDisplay = previewPanel?.style.display ?? ""
  const originalHeaderDisplay = panelHeader?.style.display ?? ""
  const suggestedTitle = String(filename || "CreateCV-Resume.pdf")
    .replace(/\.pdf$/i, "")
    .replace(/[\\/:*?"<>|]+/g, "-")
    .trim() || "CreateCV-Resume"

  try {
    document.title = suggestedTitle
    if (previewPanel) previewPanel.style.display = "block"
    if (panelHeader) panelHeader.style.display = "none"
    window.print()
  } finally {
    document.title = originalTitle
    if (previewPanel) previewPanel.style.display = originalPanelDisplay
    if (panelHeader) panelHeader.style.display = originalHeaderDisplay
  }
}
