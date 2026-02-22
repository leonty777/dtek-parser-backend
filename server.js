const express = require('express');
const cors = require('cors');
const puppeteer = require('puppeteer-extra');
const StealthPlugin = require('puppeteer-extra-plugin-stealth');

puppeteer.use(StealthPlugin());

const app = express();
const PORT = process.env.PORT || 3000;

app.use(cors());

// Кэш для расписания, чтобы не запускать браузер на каждый запрос
let cachedSchedule = null;
let lastFetchTime = null;
const CACHE_DURATION_MS = 60 * 60 * 1000; // 1 час

async function fetchFromYasno() {
    console.log('Запускаем невидимый браузер для обхода защиты...');

    const browser = await puppeteer.launch({
        headless: "new", // "new" - режим без окна
        executablePath: process.env.RENDER ? "/usr/bin/google-chrome-stable" : undefined,
        args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage']
    });

    try {
        const page = await browser.newPage();

        // Маскируемся под обычного пользователя
        await page.setUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36');

        // Переходим напрямую на API-ссылку. Браузер сам пройдет Cloudflare (если потребуется пара секунд проверки)
        console.log('Открываем страницу API Yasno...');
        await page.goto('https://api.yasno.com.ua/api/v1/pages/home/schedule-turn-off-electricity', {
            waitUntil: 'networkidle2', // Ждем пока загрузится (включая Cloudflare)
            timeout: 30000
        });

        // Пытаемся взять JSON с содержимого страницы
        const textContent = await page.evaluate(() => {
            return document.body.innerText; // Получаем чистый текст (в надежде что это JSON с API)
        });

        const data = JSON.parse(textContent);

        // Находим нужную группу
        const dniproData = data?.components?.[0]?.classes?.schedule_turn_off?.dnipro;
        const group3 = dniproData?.groups["group_3"] || dniproData?.groups["3"];

        if (group3) {
            console.log('✅ Данные успешно скачаны!');
            cachedSchedule = group3;
            lastFetchTime = Date.now();
            return { success: true, data: group3 };
        } else {
            throw new Error('Не удалось найти данные для Днепра Группы 3');
        }

    } catch (error) {
        console.error('Ошибка парсинга:', error.message);
        return { success: false, error: 'Не удалось обойти защиту или прочитать данные' };
    } finally {
        await browser.close(); // Обязательно закрываем браузер
    }
}

app.get('/api/schedule/dnipro', async (req, res) => {
    // Проверяем кэш
    if (cachedSchedule && lastFetchTime && (Date.now() - lastFetchTime < CACHE_DURATION_MS)) {
        console.log('Отдаем из кэша');
        return res.json({ success: true, data: cachedSchedule, cached: true });
    }

    // Если кэш устарел - качаем заново
    res.json({ success: true, message: "Запущен процесс обновления. Повторите запрос через 20 секунд." });

    // Запускаем в фоне, чтобы клиент не ждал 30 секунд
    fetchFromYasno();
});

// Роут для проверки, что сервер живой
app.get('/', (req, res) => {
    res.send('Бэкенд-сервер для трекера ДТЭК работает.');
});

app.listen(PORT, () => {
    console.log(`Сервер запущен на http://localhost:${PORT}`);
    console.log(`API доступно по адресу http://localhost:${PORT}/api/schedule/dnipro`);

    // Сразу скачиваем данные при старте
    fetchFromYasno();
});
