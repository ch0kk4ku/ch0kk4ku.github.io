const mounted = new WeakSet();

function mountCalendar(root, config) {
	const {
		monthNames,
		yearText,
		currentLang,
		calendarDataUrl,
		postUrlPrefix,
		heatmapWeekTemplate,
	} = config;

	// State variables
	let displayYear = new Date().getFullYear();
	let displayMonth = new Date().getMonth();
	let currentView = "day"; // 'day' | 'month' | 'year'
	let postDateMap = {};
	let allPostsData = [];
	let availableYears = [];

	async function fetchData() {
		try {
			// Reuse cached post metadata across Swup navigation.
			if (window.__allPostMetaCache) {
				allPostsData = window.__allPostMetaCache;
			} else {
				const response = await fetch(calendarDataUrl);
				allPostsData = await response.json();
				window.__allPostMetaCache = allPostsData;
			}

			// Reconstruct postDateMap and availableYears
			postDateMap = {};
			const yearsSet = new Set();
			allPostsData.forEach((post) => {
				const date = new Date(post.published);
				const dateKey = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
				if (!postDateMap[dateKey]) {
					postDateMap[dateKey] = [];
				}
				postDateMap[dateKey].push({
					id: post.id,
					title: post.title,
					published: post.published,
				});
				yearsSet.add(date.getFullYear());
			});

			availableYears = Array.from(yearsSet).sort((a, b) => b - a);

			if (root.isConnected) renderCalendar();
		} catch (error) {
			console.error("Failed to fetch calendar data", error);
		}
	}

	function renderHeatmap() {
		const container = root.querySelector("#heatmap-container");
		const monthsEl = root.querySelector("#heatmap-months");
		const gridEl = root.querySelector("#heatmap-grid");
		if (!container || !monthsEl || !gridEl) return;

		// Show heatmap only in day view
		container.style.display = currentView === "day" ? "block" : "none";
		if (currentView !== "day") return;

		// Render month labels (numbers 1-12)
		monthsEl.innerHTML = Array.from(
			{ length: 12 },
			(_, i) =>
				`<span class="text-[10px] text-neutral-400 dark:text-neutral-500 text-center">${i + 1}</span>`,
		).join("");

		// Build weekly post counts: heatmapData[month][week] = count
		const heatmapData = Array.from({ length: 12 }, () => [0, 0, 0, 0]);
		allPostsData.forEach((post) => {
			const date = new Date(post.published);
			if (date.getFullYear() !== displayYear) return;
			const month = date.getMonth();
			const day = date.getDate();
			const week = Math.min(Math.floor((day - 1) / 7), 3); // 0-3
			heatmapData[month][week]++;
		});

		// Find max for scaling
		// Render grid cells: 12 columns × 4 rows, row-major order
		// Use discrete opacity levels so low counts are still clearly visible
		const opacityLevels = [0, 0.45, 0.65, 0.85, 1];
		let cellsHtml = "";
		for (let week = 0; week < 4; week++) {
			for (let month = 0; month < 12; month++) {
				const count = heatmapData[month][week];
				const level = Math.min(count, 4);
				const bgStyle =
					count === 0
						? "background-color: var(--btn-plain-bg-hover)"
						: `background-color: var(--primary); opacity: ${opacityLevels[level]}`;
				// Generate tooltip text using i18n template
				const tooltip = heatmapWeekTemplate
					.replace("{month}", month + 1)
					.replace("{week}", week + 1)
					.replace("{count}", count);
				cellsHtml += `<div class="heatmap-cell rounded-sm" style="${bgStyle}" data-tooltip="${tooltip}" data-month="${month}"></div>`;
			}
		}
		gridEl.innerHTML = cellsHtml;

		// Click on cell to navigate to that month
		gridEl.querySelectorAll(".heatmap-cell[data-month]").forEach((cell) => {
			cell.addEventListener("click", () => {
				const m = Number.parseInt(cell.getAttribute("data-month"), 10);
				displayMonth = m;
				currentView = "day";
				renderCalendar();
			});
		});

		// Position the heatmap tooltip outside clipping ancestors.
		let tooltipEl = document.getElementById("heatmap-tooltip");
		if (!tooltipEl) {
			tooltipEl = document.createElement("div");
			tooltipEl.id = "heatmap-tooltip";
			Object.assign(tooltipEl.style, {
				position: "fixed",
				padding: "4px 8px",
				borderRadius: "6px",
				fontSize: "0.75rem",
				lineHeight: "1.2",
				background: "rgba(0,0,0,0.8)",
				color: "#fff",
				boxShadow: "0 2px 8px rgba(0,0,0,0.15)",
				pointerEvents: "none",
				opacity: "0",
				transition: "opacity 0.15s ease",
				zIndex: "9999",
				whiteSpace: "nowrap",
			});
			document.body.appendChild(tooltipEl);
		}
		gridEl.querySelectorAll(".heatmap-cell[data-tooltip]").forEach((cell) => {
			cell.addEventListener("mouseenter", () => {
				tooltipEl.textContent = cell.getAttribute("data-tooltip");
				tooltipEl.style.opacity = "1";
				const rect = cell.getBoundingClientRect();
				tooltipEl.style.left = `${rect.left + rect.width / 2 - tooltipEl.offsetWidth / 2}px`;
				tooltipEl.style.top = `${rect.top - tooltipEl.offsetHeight - 6}px`;
			});
			cell.addEventListener("mouseleave", () => {
				tooltipEl.style.opacity = "0";
			});
		});
	}

	// Render the active calendar view.
	function renderCalendar() {
		const container = root.querySelector("#calendar-view-container");
		const monthContainer = root.querySelector("#month-view-container");
		const yearContainer = root.querySelector("#year-view-container");
		const postsContainer = root.querySelector("#calendar-posts");

		// Update visibility
		if (container)
			container.style.display = currentView === "day" ? "block" : "none";
		if (monthContainer)
			monthContainer.style.display = currentView === "month" ? "grid" : "none";
		if (yearContainer)
			yearContainer.style.display = currentView === "year" ? "grid" : "none";
		if (postsContainer)
			postsContainer.style.display = currentView === "day" ? "block" : "none";

		updateHeader();

		if (currentView === "day") {
			renderDayView();
		} else if (currentView === "month") {
			renderMonthView();
		} else if (currentView === "year") {
			renderYearView();
		}

		renderHeatmap();
	}

	function updateHeader() {
		const navDisplay = root.querySelector("#current-month-display");
		const resetBtn = root.querySelector("#reset-month-btn");
		const prevBtn = root.querySelector("#prev-month-btn");
		const nextBtn = root.querySelector("#next-month-btn");

		if (navDisplay) {
			if (currentView === "day") {
				if (currentLang.startsWith("zh") || currentLang.startsWith("ja")) {
					navDisplay.textContent = `${displayYear}${yearText}${monthNames[displayMonth]}`;
				} else {
					navDisplay.textContent = `${monthNames[displayMonth]} ${displayYear}`;
				}
			} else if (currentView === "month") {
				navDisplay.textContent = `${displayYear}${yearText}`;
			} else if (currentView === "year") {
				navDisplay.textContent = yearText;
			}
		}

		if (resetBtn) {
			const now = new Date();
			const isCurrent =
				displayYear === now.getFullYear() && displayMonth === now.getMonth();
			resetBtn.style.display =
				currentView === "day" && isCurrent ? "none" : "flex";
		}

		// Hide prev/next buttons in year view as we show all years
		if (prevBtn)
			prevBtn.style.visibility = currentView === "year" ? "hidden" : "visible";
		if (nextBtn)
			nextBtn.style.visibility = currentView === "year" ? "hidden" : "visible";
	}

	function renderDayView() {
		const now = new Date();
		const currentYear = displayYear;
		const currentMonth = displayMonth;
		const currentDate = now.getDate();
		const isCurrentMonth =
			currentYear === now.getFullYear() && currentMonth === now.getMonth();

		// Get the weekday of the first day of the month.
		const firstDayOfMonth = new Date(currentYear, currentMonth, 1).getDay();

		// Get the number of days in the month.
		const daysInMonth = new Date(currentYear, currentMonth + 1, 0).getDate();

		// Build the calendar grid.
		const calendarGrid = root.querySelector("#calendar-grid");
		if (!calendarGrid) return;

		const calendarDays = [];

		// Fill the blank cells before the first day.
		for (let i = 0; i < firstDayOfMonth; i++) {
			calendarDays.push({ day: null, hasPost: false, count: 0, dateKey: "" });
		}

		// Add a cell for each day.
		for (let day = 1; day <= daysInMonth; day++) {
			const dateKey = `${currentYear}-${String(currentMonth + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
			const posts = postDateMap[dateKey] || [];
			const count = posts.length;
			calendarDays.push({
				day,
				hasPost: count > 0,
				count,
				dateKey,
			});
		}

		// Render the day cells.
		calendarGrid.innerHTML = calendarDays
			.map(({ day, hasPost, count, dateKey }) => {
				const isToday = day === currentDate && isCurrentMonth;
				const classes = [
					"calendar-day aspect-square flex items-center justify-center rounded-sm text-sm relative cursor-pointer",
				];

				if (!day) {
					classes.push("text-neutral-400 dark:text-neutral-600");
				} else if (!hasPost) {
					classes.push("text-neutral-700 dark:text-neutral-300");
				} else {
					classes.push("text-neutral-900 dark:text-neutral-100 font-bold");
				}

				if (isToday) {
					classes.push("ring-2 ring-(--primary)");
				}

				return `
        <div
          class="${classes.join(" ")}"
          data-date="${dateKey}"
          data-has-post="${hasPost}"
        >
          ${day || ""}
          ${hasPost ? '<span class="absolute bottom-0 left-1/2 -translate-x-1/2 w-1 h-1 rounded-full bg-(--primary)"></span>' : ""}
          ${hasPost && count > 1 ? `<span class="absolute top-0 right-0 text-[10px] text-(--primary) font-bold">${count}</span>` : ""}
        </div>
      `;
			})
			.join("");

		// Find all posts for the displayed month.
		const currentMonthPosts = allPostsData.filter((post) => {
			const date = new Date(post.published);
			return (
				date.getFullYear() === currentYear && date.getMonth() === currentMonth
			);
		});

		// Show the posts for the displayed month.
		showMonthlyPosts(currentMonthPosts);

		// Bind day click handlers.
		setupClickHandlers(currentMonthPosts);
	}

	function renderMonthView() {
		const container = root.querySelector("#month-view-container");
		if (!container) return;

		// Calculate which months have posts for the currently displayed year
		const monthsWithPosts = new Set();
		allPostsData.forEach((post) => {
			const date = new Date(post.published);
			if (date.getFullYear() === displayYear) {
				monthsWithPosts.add(date.getMonth());
			}
		});

		container.innerHTML = monthNames
			.map((name, index) => {
				const isCurrent = index === displayMonth;
				const hasPost = monthsWithPosts.has(index);
				const classes = [
					"p-2 text-center text-sm rounded-sm cursor-pointer hover:bg-(--btn-plain-bg-hover) transition-colors relative",
				];
				if (isCurrent) {
					classes.push("text-(--primary) font-bold bg-(--btn-plain-bg-hover)");
				} else {
					classes.push("text-neutral-700 dark:text-neutral-300");
				}

				const dotHtml = hasPost
					? '<span class="absolute bottom-1 left-1/2 -translate-x-1/2 w-1 h-1 rounded-full bg-(--primary)"></span>'
					: "";

				return `<div class="${classes.join(" ")}" data-month="${index}">${name}${dotHtml}</div>`;
			})
			.join("");

		container.querySelectorAll("[data-month]").forEach((el) => {
			el.addEventListener("click", () => {
				displayMonth = Number.parseInt(el.getAttribute("data-month"), 10);
				currentView = "day";
				renderCalendar();
			});
		});
	}

	function renderYearView() {
		const container = root.querySelector("#year-view-container");
		if (!container) return;

		container.innerHTML = availableYears
			.map((year) => {
				const isCurrent = year === displayYear;
				const classes = [
					"p-2 text-center text-sm rounded-sm cursor-pointer hover:bg-(--btn-plain-bg-hover) transition-colors relative",
				];
				if (isCurrent) {
					classes.push("text-(--primary) font-bold bg-(--btn-plain-bg-hover)");
				} else {
					classes.push("text-neutral-700 dark:text-neutral-300");
				}
				return `<div class="${classes.join(" ")}" data-year="${year}">${year}<span class="absolute bottom-1 left-1/2 -translate-x-1/2 w-1 h-1 rounded-full bg-(--primary)"></span></div>`;
			})
			.join("");

		container.querySelectorAll("[data-year]").forEach((el) => {
			el.addEventListener("click", () => {
				displayYear = Number.parseInt(el.getAttribute("data-year"), 10);
				currentView = "month";
				renderCalendar();
			});
		});
	}

	// Show all posts for the month.
	function showMonthlyPosts(currentMonthPosts) {
		const postsWrapper = root.querySelector("#calendar-posts");
		const postsList = root.querySelector("#calendar-posts-list");
		const divider = root.querySelector("#calendar-posts-divider");

		if (postsWrapper) {
			postsWrapper.style.display =
				currentMonthPosts.length > 0 ? "block" : "none";
		}

		if (postsList) {
			postsList.innerHTML = currentMonthPosts
				.map((post) => {
					const date = new Date(post.published);
					const dateStr = `${date.getMonth() + 1}-${date.getDate()}`;
					return `
        <a href="${postUrlPrefix}${post.id}/" class="flex justify-between items-center text-sm text-neutral-700 dark:text-neutral-300 hover:text-(--primary) dark:hover:text-(--primary) transition-colors px-2 py-1 rounded-sm hover:bg-(--btn-plain-bg-hover)">
          <span class="truncate">${post.title}</span>
          <span class="text-xs text-neutral-500 dark:text-neutral-400 ml-2 whitespace-nowrap">${dateStr}</span>
        </a>
      `;
				})
				.join("");

			// Toggle the divider.
			if (divider) {
				divider.style.display = currentMonthPosts.length > 0 ? "block" : "none";
			}
		}
	}

	// Bind day cell click handlers.
	function setupClickHandlers(currentMonthPosts) {
		const postsWrapper = root.querySelector("#calendar-posts");
		const calendarDays = root.querySelectorAll(".calendar-day[data-date]");
		const postsList = root.querySelector("#calendar-posts-list");
		const divider = root.querySelector("#calendar-posts-divider");

		let currentSelectedDay = null;

		calendarDays.forEach((dayElement) => {
			dayElement.addEventListener("click", () => {
				const dateKey = dayElement.getAttribute("data-date");
				const hasPost = dayElement.getAttribute("data-has-post") === "true";

				if (!hasPost || !dateKey) return;

				// Toggle the day selection.
				if (currentSelectedDay === dayElement) {
					// Clear selection and show all posts for the month.
					dayElement.classList.remove("calendar-day-selected");
					currentSelectedDay = null;
					showMonthlyPosts(currentMonthPosts);
					return;
				}

				// Clear the previously selected style.
				if (currentSelectedDay) {
					currentSelectedDay.classList.remove("calendar-day-selected");
				}

				// Mark the selected day.
				dayElement.classList.add("calendar-day-selected");
				currentSelectedDay = dayElement;

				// Look up posts for the selected day.
				const posts = postDateMap[dateKey] || [];

				if (posts.length > 0 && postsList) {
					if (postsWrapper) {
						postsWrapper.style.display = "block";
					}

					// Render the post list.
					postsList.innerHTML = posts
						.map((post) => {
							const date = new Date(post.published);
							const dateStr = `${date.getMonth() + 1}-${date.getDate()}`;
							return `
            <a href="${postUrlPrefix}${post.id}/" class="flex justify-between items-center text-sm text-neutral-700 dark:text-neutral-300 hover:text-(--primary) dark:hover:text-(--primary) transition-colors px-2 py-1 rounded-sm hover:bg-(--btn-plain-bg-hover)">
              <span class="truncate">${post.title}</span>
              <span class="text-xs text-neutral-500 dark:text-neutral-400 ml-2 whitespace-nowrap">${dateStr}</span>
            </a>
          `;
						})
						.join("");

					// Show the divider.
					if (divider) {
						divider.style.display = "block";
					}
				}
			});
		});
	}

	function changeMonth(delta) {
		if (currentView === "day") {
			displayMonth += delta;
			if (displayMonth > 11) {
				displayMonth = 0;
				displayYear++;
			} else if (displayMonth < 0) {
				displayMonth = 11;
				displayYear--;
			}
		} else if (currentView === "month") {
			displayYear += delta;
		}
		renderCalendar();
	}

	function resetToToday() {
		const now = new Date();
		displayYear = now.getFullYear();
		displayMonth = now.getMonth();
		currentView = "day";
		renderCalendar();
	}

	function initCalendar() {
		// Reset to current date on init
		const now = new Date();
		displayYear = now.getFullYear();
		displayMonth = now.getMonth();

		fetchData();

		// Bind events
		const prevBtn = root.querySelector("#prev-month-btn");
		const nextBtn = root.querySelector("#next-month-btn");
		const resetBtn = root.querySelector("#reset-month-btn");
		const navDisplay = root.querySelector("#current-month-display");

		if (prevBtn) prevBtn.onclick = () => changeMonth(-1);
		if (nextBtn) nextBtn.onclick = () => changeMonth(1);
		if (resetBtn) resetBtn.onclick = () => resetToToday();

		if (navDisplay) {
			navDisplay.onclick = () => {
				if (currentView === "day") {
					currentView = "month";
				} else if (currentView === "month") {
					currentView = "year";
				}
				renderCalendar();
			};
		}
	}

	initCalendar();
}

export function initCalendars() {
	for (const root of document.querySelectorAll("[data-calendar-config]")) {
		if (mounted.has(root)) continue;
		mounted.add(root);
		mountCalendar(root, JSON.parse(root.dataset.calendarConfig));
	}
}
