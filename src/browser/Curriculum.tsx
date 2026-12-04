import React, { useEffect, useRef, ChangeEvent } from "react"
import { useAppDispatch as useDispatch, useAppSelector as useSelector } from "../hooks"
import { Hilitor } from "../../lib/hilitor"

import * as appState from "../app/appState"
import * as uiLogger from "../app/uiLogger"
import { Collapsed, SearchBar } from "./Utils"
import * as curriculum from "./curriculumState"
import * as ESUtils from "../esutils"
import * as layout from "../ide/layoutState"
import * as userNotification from "../user/notification"
import { OLD_CURRICULUM_LOCATIONS } from "../data/old_curriculum"
import { useHeightLimiter } from "../Utils"
import { useTranslation } from "react-i18next"
import * as cai from "../cai/caiState"
import * as caiThunks from "../cai/caiThunks"
import { Language } from "common"
import { selectExtensionIcon32, selectExtensionName, selectExtensionUrl } from "../extensions/extensionState"

const SECTION_URL_CHARACTER = ":"

const copyURL = (language: Language, currentLocation: number[]) => {
    const page = urlToPermalink(curriculum.getURLForLocation(currentLocation))
    const url = `${SITE_BASE_URI}/?curriculum=${page}&language=${language}`
    window.navigator.clipboard.writeText(url)
    uiLogger.event("copy", "curriculum", { content: url })
    userNotification.show("Curriculum URL was copied to the clipboard")
}

const urlToPermalink = (url: string) => {
    return url
        .replace(".html", "")
        .replace("#", SECTION_URL_CHARACTER)
}

const getPermalinkParts = (permalink: string) => {
    return permalink.split(SECTION_URL_CHARACTER)
}

const permalinkToURL = (permalink: string) => {
    const linkParts = getPermalinkParts(permalink)
    linkParts[0] += ".html"
    if (linkParts.length === 2) {
        linkParts[0] += "#"
    }
    return linkParts.join("")
}

const checkLegacyURLs = (permalink: string) => {
    const linkParts = getPermalinkParts(permalink)
    // first check to see if the full permalink exists in our legacy mapping
    let url = OLD_CURRICULUM_LOCATIONS[permalink]
    if (url !== undefined) {
        return url
    }
    // if not, and if the permalink includes a section hash,
    // then check if just the portion to the left of the hash exists in our legacy mapping
    if (linkParts.length === 2) {
        url = OLD_CURRICULUM_LOCATIONS[linkParts[0]]
        if (url !== undefined) {
            url += "#" + linkParts[1]
        }
    }
    // url will be undefined if we don't have a legacy mapping for it, and then we attempt to load url as-is
    return url
}

const TableOfContentsChapter = ({ unitIdx, ch, chIdx }: { unitIdx: number, ch: curriculum.TOCItem, chIdx: number }) => {
    const dispatch = useDispatch()
    const focus = useSelector(curriculum.selectFocus)
    const toc = useSelector(curriculum.selectTableOfContents)
    const chNumForDisplay = curriculum.getChNumberForDisplay(toc, unitIdx, chIdx)
    const location = useSelector(curriculum.selectCurrentLocation)
    const isCurrentChapter = location[0] === unitIdx && location[1] === chIdx
    const { t } = useTranslation()
    return (
        <li
            className="ltr:pl-5 rtl:pr-5 py-0.5"
            onClick={(e) => { e.stopPropagation(); dispatch(curriculum.toggleFocus([unitIdx, chIdx])) }}
        >
            <div className="flex items-start">
                <span>
                    {ch.sections && ch.sections.length > 0 &&
                    <button className="scale:text-sm scale:ltr:mr-1 scale:rtl:ml-1" aria-label={`${focus[1] === chIdx ? t("curriculum.collapseChapterDescriptive", { title: ch.title }) : t("curriculum.expandChapterDescriptive", { title: ch.title })}`} title={`${focus[1] === chIdx ? t("curriculum.collapseChapter") : t("curriculum.expandChapter")}`}><i className={`icon icon-arrow-${focus[1] === chIdx ? "down" : "right"}`} /></button>}
                </span>
                <a href="#"
                    className="scale:text-sm text-black dark:text-white flex"
                    onClick={e => { e.preventDefault(); e.stopPropagation(); dispatch(curriculum.fetchContent({ location: [unitIdx, chIdx], url: ch.URL })) }}>
                    <span>{chNumForDisplay}{chNumForDisplay && <>.</>}</span>
                    <span className="scale:ltr:pl-1 scale:rtl:pr-1">{ch.title}</span>
                </a>
            </div>
            <ul>
                {focus[1] === chIdx && ch.sections &&
                ch.sections.map((sec, secIdx) =>
                    <li role="button" aria-label={t("curriculum.openSection", { section: sec.title })} key={secIdx}
                        className={"scale:py-1" + (isCurrentChapter && location[2] === secIdx ? " bg-blue-100 dark:bg-gray-700" : "")}
                    >
                        <span className="scale:ltr:pl-10 scale:rtl:pr-10 flex">
                            <a href="#"
                                className="scale:text-sm text-black dark:text-white flex"
                                onClick={(e) => { e.preventDefault(); e.stopPropagation(); dispatch(curriculum.fetchContent({ location: [unitIdx, chIdx, secIdx], url: sec.URL })) }}
                                aria-current={isCurrentChapter && location[2] === secIdx ? "page" : "false"}
                            >
                                <span>{chNumForDisplay}.{secIdx + 1} </span>
                                <span className="ltr:pl-1 rtl:pr-1">{sec.title}</span>
                            </a>
                        </span>
                    </li>
                )}
            </ul>
        </li>
    )
}

const TableOfContents = () => {
    const dispatch = useDispatch()
    const focus = useSelector(curriculum.selectFocus)
    const toc = useSelector(curriculum.selectTableOfContents)
    const currentLocation = useSelector(curriculum.selectCurrentLocation)
    const { t } = useTranslation()
    return (
        <>
            <div className="inline-block scale:text-sm font-bold text-center w-full">{t("curriculum.toc")}</div>
            <hr className="border-1 my-1 border-black dark:border-white" />
            <ul id="toc" className="select-none">
                {toc.map((unit, unitIdx) => (
                    <li key={unitIdx}
                        className=""
                        onClick={() => dispatch(curriculum.toggleFocus([unitIdx, null]))}>
                        <div className={"p-1 flex items-start" + (currentLocation[0] === unitIdx && currentLocation.length === 1 ? " bg-blue-100 dark:bg-gray-700" : "")}>
                            {unit.chapters && unit.chapters.length > 0 &&
                            <button aria-label={focus[0] === unitIdx ? t("curriculum.collapseUnitDescriptive", { title: unit.title }) : t("curriculum.expandUnitDescriptive", { title: unit.title })}
                                title={focus[0] === unitIdx ? t("curriculum.collapseUnit") : t("curriculum.expandUnit")}>
                                <i className={`scale:text-sm ltr:pr-1 rtl:pl-1 icon icon-arrow-${focus[0] === unitIdx ? "down" : "right"}`} />
                            </button>}
                            <a href="#" className="text-black scale:text-sm dark:text-white"
                                aria-current={currentLocation.length === 1 && currentLocation[0] === unitIdx ? "page" : "false"}
                                onClick={e => { e.preventDefault(); e.stopPropagation(); dispatch(curriculum.fetchContent({ location: [unitIdx], url: unit.URL })) }}>{unit.title}
                            </a>
                        </div>
                        <ul>
                            {focus[0] === unitIdx && unit.chapters &&
                        unit.chapters.map((ch, chIdx) => <TableOfContentsChapter key={chIdx} {...{ unit, unitIdx, ch, chIdx }} />)}
                        </ul>
                    </li>
                ))}
            </ul>
        </>
    )
}

const CurriculumHeader = () => {
    const dispatch = useDispatch()
    // CurriculumHeader is always rendered in the curriculum pane

    return (
        <div id="curriculum-header" style={{ position: "relative" }}>
            <TitleBar isCurriculumPane={true} />
            <NavigationBar />

            <div onFocus={() => dispatch(curriculum.showResults(true))}
                onBlur={(e: React.FocusEvent<HTMLDivElement>) => (!e.currentTarget.contains(e.relatedTarget as Node)) && dispatch(curriculum.showResults(false))}>
                <CurriculumSearchBar />
                <CurriculumSearchResults />
            </div>
        </div>
    )
}

const CurriculumSearchBar = () => {
    const dispatch = useDispatch()
    const { t } = useTranslation()
    const searchText = useSelector(curriculum.selectSearchText)
    const dispatchSearch = (event: ChangeEvent<HTMLInputElement>) => dispatch(curriculum.setSearchText(event.target.value))
    const dispatchReset = () => dispatch(curriculum.setSearchText(""))
    const highlight = useSelector(cai.selectHighlight).zone === "curriculumSearchBar"
    return <SearchBar {... { searchText, dispatchSearch, dispatchReset, id: "curriculumSearchBar", aria: t("ariaDescriptors:curriculum.searchBar"), highlight }} />
}

const CurriculumSearchResults = () => {
    const dispatch = useDispatch()
    const results = useSelector(curriculum.selectSearchResults)
    const showResults = useSelector(curriculum.selectShowResults) && (results.length > 0)
    const [resultsRef, resultsStyle] = useHeightLimiter(showResults)

    return showResults
        ? (
            <div ref={resultsRef} className="absolute z-50 w-full border-b border-black bg-white dark:bg-gray-900" style={resultsStyle}>
                {results.map(result =>
                    <a key={result.id} href="#" onClick={e => { e.preventDefault(); dispatch(curriculum.fetchContent({ url: result.id })); dispatch(curriculum.showResults(false)) }}>
                        <div className="px-2.5 py-1 text-sm search-item text-black dark:text-white">{result.title}</div>
                    </a>)}
            </div>
        )
        : null
}

export const TitleBar = ({ isCurriculumPane, title, closeTitle, showActions = true }: {
    isCurriculumPane: boolean, title?: string, closeTitle?: string, showActions?: boolean
}) => {
    const { t } = useTranslation()
    const dispatch = useDispatch()
    const language = useSelector(appState.selectScriptLanguage)
    const location = useSelector(curriculum.selectCurrentLocation)
    const pageTitle = useSelector(curriculum.selectPageTitle)
    const extensionIcon32 = useSelector(selectExtensionIcon32)
    const extensionName = useSelector(selectExtensionName)
    const extensionUrl = useSelector(selectExtensionUrl)
    const paneTitle = title ?? (isCurriculumPane ? t("curriculum.title") : t("extension"))
    const closeButtonTitle = closeTitle ?? (isCurriculumPane ? t("curriculum.close") : t("extension.close"))

    if (ES_WEB_SHOW_CAI || ES_WEB_SHOW_CHAT) {
        useEffect(() => {
            if (!pageTitle?.includes("Loading")) {
                dispatch(caiThunks.curriculumPage([location, pageTitle]))
            }
        }, [location, pageTitle])
    }

    return (
        <div className="flex items-center p-2 text-base bg-white text-black dark:bg-gray-900 dark:text-white">
            <div className="ltr:pl-2 ltr:pr-4 rtl:pl-4 rtl:pr-3 font-semibold truncate">
                <h2>{paneTitle.toLocaleUpperCase()}</h2>
            </div>
            <div>
                <button
                    id="eastPaneToggle"
                    className="flex justify-end w-7 h-4 p-0.5 rounded-full cursor-pointer bg-black dark:bg-gray-700"
                    onClick={() => {
                        dispatch(layout.setEast({ open: false }))
                        window.requestAnimationFrame(() => {
                            document.getElementById("eastPaneToggle")?.focus()
                        })
                    }}
                    title={closeButtonTitle}
                    aria-label={closeButtonTitle}
                >
                    <div className="w-3 h-3 bg-white rounded-full">&nbsp;</div>
                </button>
            </div>
            {showActions && <div className="flex items-center ltr:ml-auto rtl:mr-auto">
                {isCurriculumPane && <>
                    <button className="px-2 -my-1 text-lg" onClick={() => copyURL(language, location)} title={t("curriculum.copyURL")}>
                        <i className="icon icon-link" />
                    </button>
                    <button className="h-fit border-2 -my-1 border-black dark:border-white text-sm px-2.5 rounded-lg font-bold mx-1.5 align-middle"
                        title={t("ariaDescriptors:curriculum.switchScriptLanguage", { language: language === "python" ? "javascript" : "python" })}
                        onClick={() => {
                            const newLanguage = (language === "python" ? "javascript" : "python")
                            dispatch(appState.setScriptLanguage(newLanguage))
                        }}>
                        {language === "python" ? "PY" : "JS"}
                    </button>
                    {extensionUrl && (
                        <button
                            className="inline-flex items-center justify-center w-8 h-8 ml-2 rounded bg-gray-100 dark:bg-gray-800 border border-gray-300 dark:border-gray-600 shadow-inner hover:bg-gray-200 dark:hover:bg-gray-700"
                            title={t("extension.switchToExtension", { extensionName })}
                            aria-label={t("extension.switchToExtension", { extensionName })}
                            onClick={() => { dispatch(appState.setEastContent("extension")) }}>
                            {extensionIcon32
                                ? <img src={extensionIcon32} alt="" className="w-5 h-5" />
                                : <span aria-hidden="true" className="flex items-center justify-center w-5 h-5 rounded bg-gray-300 dark:bg-gray-600 text-black dark:text-white text-xs font-bold">{t("extension.iconLetter")}</span>}
                        </button>
                    )}
                </>}
                {!isCurriculumPane && (
                    <button
                        className="inline-flex items-center p-1 text-xs rounded bg-gray-100 dark:bg-gray-800 border border-gray-300 dark:border-gray-600 shadow-inner hover:bg-gray-200 dark:hover:bg-gray-700 ml-2"
                        title={t("curriculum.title")}
                        onClick={() => { dispatch(appState.setEastContent("curriculum")) }}
                        type="button">
                        {t("curriculum.title").toLocaleUpperCase()}
                    </button>
                )}
            </div>}
        </div>
    )
}

const CurriculumPane = () => {
    const dispatch = useDispatch()
    const { t } = useTranslation()
    const language = useSelector(appState.selectScriptLanguage)
    const currentLocale = useSelector(appState.selectLocale)
    const fontSize = useSelector(appState.selectFontSize)
    const theme = useSelector(appState.selectColorTheme)
    const paneIsOpen = useSelector(layout.isEastOpen)
    const content = useSelector(curriculum.selectContent)
    const curriculumLocale = useSelector(curriculum.selectCurriculumLocale)
    // Direction follows the curriculum's locale, which can differ from the UI locale (e.g. English content under an rtl UI).
    const curriculumDirection = (curriculumLocale ?? currentLocale).direction
    const curriculumBody = useRef<HTMLElement>(null)
    const focusPending = useSelector(curriculum.selectFocusPending)

    useEffect(() => {
        if (content && curriculumBody.current) {
            curriculumBody.current.appendChild(content)
            curriculumBody.current.scrollTop = 0
            // Make all headings programmatically focusable for keyboard and screen reader navigation
            ;(content as Element).querySelectorAll("h1, h2, h3, h4, h5, h6").forEach((el: Element) => {
                (el as HTMLElement).setAttribute("tabindex", "-1")
            })
            return () => content.remove()
        }
    }, [content, paneIsOpen])

    // Runs after the content-appending effect (effects fire in declaration order).
    // When the command palette navigates to a curriculum page, focusPending is true
    // and we move focus to the first heading of the freshly-appended content.
    useEffect(() => {
        if (content && focusPending && curriculumBody.current) {
            dispatch(curriculum.setFocusPending(false))
            const heading = curriculumBody.current.querySelector<HTMLElement>("h1, h2, h3, h4, h5, h6")
            if (heading) heading.focus()
        }
    }, [content, focusPending, dispatch])

    useEffect(() => {
        // <script> tags in the content may add elements to the DOM,
        // so we wrap this in a useEffect() and run it after inserting the content.
        if (content) {
            // Filter content by language.
            const p = (language === "python")
            content.querySelectorAll(".curriculum-python,.copy-btn-python").forEach((e: HTMLElement) => (e.hidden = !p))
            content.querySelectorAll(".curriculum-javascript,.copy-btn-javascript").forEach((e: HTMLElement) => (e.hidden = p))

            // Apply color theme to code blocks.
            if (theme === "light") {
                content.querySelectorAll(".listingblock.curriculum-javascript").forEach((el: HTMLElement) => el.classList.add("default-pygment"))
                content.querySelectorAll(".listingblock.curriculum-python").forEach((el: HTMLElement) => el.classList.add("default-pygment"))
            } else {
                content.querySelectorAll(".listingblock.curriculum-javascript").forEach((el: HTMLElement) => el.classList.remove("default-pygment"))
                content.querySelectorAll(".listingblock.curriculum-python").forEach((el: HTMLElement) => el.classList.remove("default-pygment"))
            }
        }
    }, [content, language, paneIsOpen])

    useEffect(() => {
        const frame: HTMLIFrameElement = content?.querySelector("#gmFrame")
        if (frame) frame.contentWindow!.postMessage({ lang: language }, "*")
    }, [language])

    // Highlight search text matches found in the curriculum.
    const hilitor = new Hilitor("curriculum")
    const searchText = useSelector(curriculum.selectSearchText)
    hilitor.setMatchType("left")
    useEffect(() => {
        hilitor.apply(searchText)
        return () => hilitor.remove()
    }, [content, searchText])

    const scaledFontSize = useSelector(appState.selectScaledFontSize)

    return (
        <div dir={currentLocale.direction} style={{ fontSize: `${scaledFontSize}px` }}
            className="font-sans h-full flex flex-col bg-white text-black dark:bg-gray-900 dark:text-white">
            {paneIsOpen
                ? (
                    <>
                        <CurriculumHeader />
                        <div id="curriculum" dir={curriculumDirection} className={`${theme === "light" ? "curriculum-light" : "dark"} ${curriculumDirection === "rtl" ? "curriculum-rtl" : ""}`} style={{ fontSize }}>
                            {content
                                ? <article ref={curriculumBody} id="curriculum-body" lang={curriculumLocale?.localeCode} aria-label={t("curriculum.title")} className="prose dark:prose-dark px-5 h-full max-w-none overflow-y-auto" style={{ fontSize }} />
                                : <div className="flex flex-col items-center">
                                    <div className="text-2xl text-center py-8">Loading curriculum...</div>
                                    <div className="animate-spin es-spinner" style={{ width: "90px", height: "90px" }} />
                                </div>}
                        </div>
                    </>
                )
                : <Collapsed title={t("curriculum.title").toLocaleUpperCase()} position="east" />}
        </div>
    )
}

const NavigationBar = () => {
    const dispatch = useDispatch()
    const { t } = useTranslation()
    const location = useSelector(curriculum.selectCurrentLocation)
    const toc = useSelector(curriculum.selectTableOfContents)
    const tocPages = useSelector(curriculum.selectPages)
    const currentLocale = useSelector(appState.selectLocale)

    const progress = (location[2] === undefined ? 0 : (location[2] + 1) / (toc[location[0]]!.chapters?.[location[1]].sections?.length ?? 1))
    const showTableOfContents = useSelector(curriculum.selectShowTableOfContents)
    const pageTitle = useSelector(curriculum.selectPageTitle)
    const triggerRef = useRef<HTMLButtonElement>(null)
    const [dropdownRef, tocStyle] = useHeightLimiter(showTableOfContents, "46px")

    const handleClick = (event: Event) => {
        const target = event.target as Node
        if (!dropdownRef.current?.contains(target) && !triggerRef.current?.contains(target)) {
            dispatch(curriculum.showTableOfContents(false))
        }
    }

    useEffect(() => {
        document.addEventListener("mousedown", handleClick)
        return () => document.removeEventListener("mousedown", handleClick)
    }, [])

    return (
        <>
            <div id="curriculum-navigation" className="w-full flex justify-between items-stretch cursor-pointer select-none text-white bg-blue hover:bg-gray-700">
                {((location + "") === (tocPages[0] + ""))
                    ? <span />
                    : <button aria-label={t("curriculum.previousPage")} className="p-1.5" onClick={() => dispatch(curriculum.fetchContent({ location: curriculum.adjustLocation(tocPages, location, -1) }))} title={t("curriculum.previousPage")}>
                        <i className={`icon icon-arrow-${currentLocale.direction === "rtl" ? "right2" : "left2"}`} />
                    </button>}
                <button ref={triggerRef} className="w-full" title={t("curriculum.showTOC")} onClick={() => dispatch(curriculum.showTableOfContents(!showTableOfContents))}>
                    <h3 className="scale:text-sm" aria-label={t("curriculum.showTOC")} title={t("curriculum.showTOC")}>
                        {pageTitle}
                        <i className="icon icon-arrow-down2 scale:text-xs scale:p-1" />
                    </h3>
                </button>
                {((location + "") === (tocPages[tocPages.length - 1] + ""))
                    ? <span />
                    : <button aria-label={t("curriculum.nextPage")} className="p-1.5" onClick={() => dispatch(curriculum.fetchContent({ location: curriculum.adjustLocation(tocPages, location, +1) }))} title={t("curriculum.nextPage")}>
                        <i className={`icon icon-arrow-${currentLocale.direction === "rtl" ? "left2" : "right2"}`} />
                    </button>}
            </div>
            <div className={`z-50 pointer-events-none absolute w-full px-2 py-1.5 ${showTableOfContents ? "" : "hidden"}`}>
                <div ref={dropdownRef} style={tocStyle}
                    className="w-full pointer-events-auto p-2.5 border border-black bg-white dark:bg-black">
                    <TableOfContents />
                </div>
            </div>
            <div className="w-full" style={{ height: "7px" }}>
                <div className="h-full" style={{ width: progress * 100 + "%", backgroundColor: "#5872AD" }} />
            </div>
        </>
    )
}

let initialized = false

export const Curriculum = () => {
    const dispatch = useDispatch()

    if (!initialized) {
        // Handle URL parameters.
        const curriculumParam = ESUtils.getURLParameter("curriculum")

        if (curriculumParam !== null) {
            // check if this value exists in our old locations file first
            const url = checkLegacyURLs(curriculumParam)
            if (url !== undefined) {
                dispatch(curriculum.fetchContent({ url }))
            } else {
                dispatch(curriculum.fetchContent({ url: permalinkToURL(curriculumParam) }))
            }
        }

        if (curriculumParam === null) {
            // Load welcome page initially.
            dispatch(curriculum.fetchContent({ location: [0] }))
        }

        const languageParam = ESUtils.getURLParameter("language")
        if (languageParam && ["python", "javascript"].includes(languageParam)) {
            // If the user has a script open, that language overwrites this one due to ideController
            // this is probably a bug, but the old curriculumPaneController has the same behavior.
            dispatch(appState.setScriptLanguage(languageParam))
        }

        initialized = true
    }

    return <CurriculumPane />
}
