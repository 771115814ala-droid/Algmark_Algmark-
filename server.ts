import 'dotenv/config';
import express from 'express';
import fs from 'fs';
import path from 'path';
import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';

const PORT = Number(process.env.PORT) || 3000;
const DATA_DIR = process.env.VERCEL
  ? path.join('/tmp', 'data')
  : path.resolve(process.cwd(), 'data');
const DB_FILE = path.join(DATA_DIR, 'registrations.json');

function ensureDb() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  if (!fs.existsSync(DB_FILE)) {
    fs.writeFileSync(DB_FILE, JSON.stringify([], null, 2), 'utf-8');
  }
}

function readRegistrations(): any[] {
  ensureDb();
  try {
    const raw = fs.readFileSync(DB_FILE, 'utf-8');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeRegistrations(records: any[]) {
  ensureDb();
  const tmpFile = `${DB_FILE}.tmp`;
  fs.writeFileSync(tmpFile, JSON.stringify(records, null, 2), 'utf-8');
  fs.renameSync(tmpFile, DB_FILE);
}

function getAiClient() {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    throw new Error('GEMINI_API_KEY_MISSING');
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function parseBase64Payload(imageDataUrl: string, fallbackMime = 'image/jpeg') {
  if (!imageDataUrl || typeof imageDataUrl !== 'string') {
    throw new Error('INVALID_IMAGE');
  }
  const trimmed = imageDataUrl.trim();
  const match = trimmed.match(/^data:([^;,]+)(?:;[^,]*)?;base64,([\s\S]+)$/);
  if (match) {
    return {
      mimeType: match[1].trim() || fallbackMime,
      data: match[2].replace(/\s+/g, ''),
    };
  }
  return { mimeType: fallbackMime, data: trimmed.replace(/\s+/g, '') };
}

function normalizeDigits(val: string): string {
  return val
    .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
    .replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)));
}

function cleanWhitespace(val: string): string {
  return val.replace(/\s+/g, ' ').trim();
}

function stripLeadingLabel(val: string): string {
  return val.replace(/^[\u0600-\u06FFa-zA-Z\s]{1,25}:\s*/, '').trim();
}

function normalizeDateText(val: string): string {
  const digits = normalizeDigits(val).replace(/[/.]/g, '-').trim();
  const ymd = digits.match(/((?:19|20)\d{2})-(\d{1,2})-(\d{1,2})/);
  if (ymd) {
    return `${ymd[1]}-${ymd[2].padStart(2, '0')}-${ymd[3].padStart(2, '0')}`;
  }
  const dmy = digits.match(/(\d{1,2})-(\d{1,2})-((?:19|20)\d{2})/);
  if (dmy) {
    return `${dmy[3]}-${dmy[2].padStart(2, '0')}-${dmy[1].padStart(2, '0')}`;
  }
  return digits;
}

function sanitizeVin(val: string): string {
  const cleaned = normalizeDigits(val)
    .toUpperCase()
    .replace(/[^A-Z0-9-]/g, '');
  const noHyphen = cleaned.replace(/-/g, '');
  // Standard 17-character ISO 3779 VINs never contain I, O, or Q
  if (noHyphen.length === 17) {
    return noHyphen.replace(/O/g, '0').replace(/I/g, '1').replace(/Q/g, '0');
  }
  return cleaned;
}

function sanitizeBloodType(val: string): string {
  const upper = cleanWhitespace(val).toUpperCase().replace(/\s+/g, '');
  if (!upper) return '';
  const matchPrefix = upper.match(/^([+-])(AB|A|B|O)$/);
  if (matchPrefix) return `${matchPrefix[2]}${matchPrefix[1]}`;
  const matchSuffix = upper.match(/^(AB|A|B|O)([+-])$/);
  if (matchSuffix) return `${matchSuffix[1]}${matchSuffix[2]}`;
  return cleanWhitespace(val);
}

function normalizeExtractedFields(
  record: Record<string, string>,
  digitFields: string[]
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(record)) {
    out[k] = typeof v === 'string' ? cleanWhitespace(v) : '';
  }
  for (const key of digitFields) {
    if (typeof out[key] === 'string' && out[key]) {
      out[key] = normalizeDigits(out[key]);
    }
  }
  return out;
}

function sanitizeCustomsData(rawData: Record<string, string>): Record<string, string> {
  const data = normalizeExtractedFields(rawData, [
    'declarationNumber',
    'declarationDate',
    'trim',
    'year',
    'vin',
    'engineNumber',
    'cylinders',
  ]);
  if (data.declarationNumber) {
    data.declarationNumber = stripLeadingLabel(data.declarationNumber);
  }
  if (data.declarationDate) {
    data.declarationDate = normalizeDateText(stripLeadingLabel(data.declarationDate));
  }
  if (data.year) {
    const yearMatch = data.year.match(/(?:19|20)\d{2}/);
    if (yearMatch) data.year = yearMatch[0];
  }
  if (data.vin) {
    data.vin = sanitizeVin(stripLeadingLabel(data.vin));
  }
  if (data.engineNumber) {
    data.engineNumber = stripLeadingLabel(data.engineNumber)
      .toUpperCase()
      .replace(/\s+/g, '');
  }
  if (data.color) {
    data.color = stripLeadingLabel(data.color);
  }
  return data;
}

function sanitizeIdCardData(rawData: Record<string, string>): Record<string, string> {
  const data = normalizeExtractedFields(rawData, ['nationalId', 'birthDate']);
  if (data.fullName) {
    data.fullName = stripLeadingLabel(data.fullName);
  }
  if (data.nationalId) {
    data.nationalId = stripLeadingLabel(data.nationalId)
      .toUpperCase()
      .replace(/[\s-]+/g, '');
  }
  if (data.birthDate) {
    data.birthDate = normalizeDateText(stripLeadingLabel(data.birthDate));
  }
  if (data.bloodType) {
    data.bloodType = sanitizeBloodType(stripLeadingLabel(data.bloodType));
  }
  if (data.birthPlace) {
    data.birthPlace = stripLeadingLabel(data.birthPlace);
  }
  if (data.issuePlace) {
    data.issuePlace = stripLeadingLabel(data.issuePlace);
  }
  return data;
}

function parseAiJson(rawText: string | undefined): Record<string, string> {
  if (!rawText || typeof rawText !== 'string') {
    throw new Error('EMPTY_AI_RESPONSE');
  }
  let cleaned = rawText.trim();
  const fenceMatch = cleaned.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  if (fenceMatch) {
    cleaned = fenceMatch[1].trim();
  }
  const firstBrace = cleaned.indexOf('{');
  const lastBrace = cleaned.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    cleaned = cleaned.slice(firstBrace, lastBrace + 1);
  }
  if (!cleaned) {
    throw new Error('EMPTY_AI_RESPONSE');
  }
  const parsed = JSON.parse(cleaned);
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    const normalized: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed)) {
      normalized[k] = typeof v === 'string' ? v.trim() : v == null ? '' : String(v).trim();
    }
    return normalized;
  }
  throw new Error('EMPTY_AI_RESPONSE');
}

function extractErrorInfo(err: any) {
  let msg = String(err?.message || '');
  let status = Number(err?.status ?? err?.code ?? err?.error?.code ?? 0);
  let statusCodeText = String(err?.error?.status ?? '');

  if (msg.startsWith('{')) {
    try {
      const parsed = JSON.parse(msg);
      if (parsed?.error) {
        status = Number(parsed.error.code ?? status) || status;
        statusCodeText = String(parsed.error.status ?? statusCodeText);
        msg = String(parsed.error.message ?? msg);
      }
    } catch {
      // ignore non-JSON message
    }
  }

  return {
    status: Number.isFinite(status) ? status : 0,
    statusCodeText,
    msg,
  };
}

const modelCooldownUntil = new Map<string, number>();

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('MODEL_TIMEOUT')), timeoutMs);
  });
  try {
    return await Promise.race([promise, timeoutPromise]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function generateJsonWithFallback(
  ai: GoogleGenAI,
  params: Parameters<GoogleGenAI['models']['generateContent']>[0],
  context: string
): Promise<Record<string, string>> {
  const baseModels =
    params.model === 'gemini-4-hydrogen'
      ? ['gemini-4-hydrogen', 'gemini-3.1-flash-lite']
      : [params.model];

  const now = Date.now();
  const activeModels = baseModels.filter((m) => (modelCooldownUntil.get(m) ?? 0) <= now);
  const modelsToTry = activeModels.length > 0 ? activeModels : baseModels;

  // Build an interleaved schedule on transient failures:
  // primary -> fallback -> primary -> fallback (if both are active)
  const schedule: Array<{ modelName: string; waitBeforeMs: number }> = [];
  if (modelsToTry.length === 2) {
    schedule.push(
      { modelName: modelsToTry[0], waitBeforeMs: 0 },
      { modelName: modelsToTry[1], waitBeforeMs: 400 },
      { modelName: modelsToTry[0], waitBeforeMs: 1200 },
      { modelName: modelsToTry[1], waitBeforeMs: 1200 }
    );
  } else {
    schedule.push(
      { modelName: modelsToTry[0], waitBeforeMs: 0 },
      { modelName: modelsToTry[0], waitBeforeMs: 900 },
      { modelName: modelsToTry[0], waitBeforeMs: 1500 }
    );
  }

  const skippedModels = new Set<string>();
  const totalDeadline = Date.now() + 36000;
  let lastError: any;

  for (let i = 0; i < schedule.length; i++) {
    const { modelName, waitBeforeMs } = schedule[i];
    if (skippedModels.has(modelName)) continue;

    const remainingBeforeWait = totalDeadline - Date.now();
    if (remainingBeforeWait <= 1500) break;

    if (waitBeforeMs > 0) {
      await new Promise((resolve) =>
        setTimeout(resolve, Math.min(waitBeforeMs, Math.max(0, remainingBeforeWait - 1500)))
      );
    }

    const remainingMs = totalDeadline - Date.now();
    if (remainingMs <= 1200) break;

    const hasOtherModelRemaining = schedule
      .slice(i + 1)
      .some((step) => step.modelName !== modelName && !skippedModels.has(step.modelName));
    const maxPerAttempt = modelName === 'gemini-4-hydrogen' ? 18000 : 10000;
    const attemptTimeoutMs = hasOtherModelRemaining
      ? Math.min(maxPerAttempt, remainingMs)
      : remainingMs;

    let modelConfig = params.config;
    if (params.config && modelName === 'gemini-3.1-flash-lite') {
      const { thinkingConfig: _omit, ...restConfig } = params.config;
      modelConfig = restConfig;
    }

    const t0 = Date.now();
    try {
      const response = await withTimeout(
        ai.models.generateContent({
          ...params,
          model: modelName,
          config: modelConfig,
        }),
        attemptTimeoutMs
      );
      const parsed = parseAiJson(response.text);
      console.log(`[AI OCR] context=${context} model=${modelName} ms=${Date.now() - t0}`);
      return parsed;
    } catch (err: any) {
      lastError = err;
      const elapsed = Date.now() - t0;
      const { status, statusCodeText, msg } = extractErrorInfo(err);
      const isAuthError =
        msg === 'GEMINI_API_KEY_MISSING' ||
        status === 403 ||
        statusCodeText === 'PERMISSION_DENIED' ||
        msg.includes('PERMISSION_DENIED') ||
        msg.includes('API_KEY_INVALID') ||
        msg.includes('API key not valid');

      if (isAuthError) {
        throw err;
      }

      const isDailyQuota =
        (status === 429 || statusCodeText === 'RESOURCE_EXHAUSTED' || msg.includes('RESOURCE_EXHAUSTED')) &&
        (msg.includes('PerDay') || msg.includes('GenerateRequestsPerDay') || msg.includes('free_tier'));

      if (isDailyQuota) {
        modelCooldownUntil.set(modelName, Date.now() + 10 * 60 * 1000);
        skippedModels.add(modelName);
        console.log(`[AI OCR] skipping ${modelName} (daily quota)`);
        continue;
      }

      if (status === 404 || statusCodeText === 'NOT_FOUND') {
        modelCooldownUntil.set(modelName, Date.now() + 10 * 60 * 1000);
        skippedModels.add(modelName);
        console.log(`[AI OCR] skipping ${modelName} (404)`);
        continue;
      }

      const isTimeout = msg === 'MODEL_TIMEOUT';
      if (isTimeout) {
        if (hasOtherModelRemaining) {
          modelCooldownUntil.set(modelName, Date.now() + 60 * 1000);
        }
        skippedModels.add(modelName);
        console.log(`[AI OCR] skipping ${modelName} (timeout ${elapsed}ms)`);
        continue;
      }

      const isBadJson = msg === 'EMPTY_AI_RESPONSE' || err instanceof SyntaxError;
      const isTransient =
        status === 429 ||
        status === 500 ||
        status === 502 ||
        status === 503 ||
        status === 504 ||
        statusCodeText === 'RESOURCE_EXHAUSTED' ||
        statusCodeText === 'UNAVAILABLE' ||
        isBadJson;

      if (!isTransient) {
        throw err;
      }

      console.log(`[AI OCR] transient ${status || msg} on ${modelName} (${elapsed}ms)`);
    }
  }
  throw lastError;
}

function handleAiRouteError(res: express.Response, error: any, fallbackMessage: string, context: string) {
  const { status, statusCodeText, msg } = extractErrorInfo(error);

  if (msg === 'GEMINI_API_KEY_MISSING') {
    res.status(503).json({
      success: false,
      error: 'مفتاح Gemini API غير مهيأ على الخادم. يرجى التأكد من إضافته في Settings > Secrets.',
    });
    return;
  }
  if (msg === 'INVALID_IMAGE') {
    res.status(400).json({ success: false, error: 'الصورة المرفوعة غير صالحة أو فارغة.' });
    return;
  }
  if (
    status === 403 ||
    statusCodeText === 'PERMISSION_DENIED' ||
    msg.includes('PERMISSION_DENIED') ||
    msg.includes('API_KEY_INVALID') ||
    msg.includes('API key')
  ) {
    console.error(`${context} auth/key error:`, msg);
    res.status(status === 400 ? 400 : 403).json({
      success: false,
      error: 'مفتاح Gemini API غير صالح أو لا يملك الصلاحية المطلوبة. يرجى التحقق منه في Settings > Secrets.',
      detail: msg,
    });
    return;
  }
  if (status === 404 || statusCodeText === 'NOT_FOUND' || msg.includes('NOT_FOUND')) {
    console.error(`${context} model not found:`, msg);
    res.status(404).json({
      success: false,
      error: 'نموذج الذكاء الاصطناعي المطلوب غير متاح حالياً.',
      detail: msg,
    });
    return;
  }
  if (status === 429 || statusCodeText === 'RESOURCE_EXHAUSTED' || msg.includes('RESOURCE_EXHAUSTED')) {
    console.log(`${context} quota exceeded:`, msg);
    res.status(429).json({
      success: false,
      error:
        'تم استنفاد الحصة اليومية المجانية للذكاء الاصطناعي. يمكنك الترقية أو اختيار مفتاح API مفعّل للفوترة من Settings > Secrets لزيادة الحد المسموح.',
      detail: msg,
    });
    return;
  }
  if (
    status === 503 ||
    statusCodeText === 'UNAVAILABLE' ||
    msg.includes('high demand') ||
    msg.includes('UNAVAILABLE')
  ) {
    console.log(`${context} temporary high demand (503)`);
    res.status(503).json({
      success: false,
      error: 'تشهد خدمة الذكاء الاصطناعي ضغطاً مؤقتاً حالياً. يرجى الضغط على زر الاستخراج مرة أخرى بعد لحظات.',
      detail: msg,
    });
    return;
  }
  if (msg === 'MODEL_TIMEOUT') {
    console.log(`${context} timeout error`);
    res.status(504).json({
      success: false,
      error: 'استغرق تحليل الصورة وقتاً أطول من المعتاد. يرجى المحاولة مرة أخرى بصورة أصغر أو أوضح.',
    });
    return;
  }
  if (msg === 'EMPTY_AI_RESPONSE' || error instanceof SyntaxError) {
    console.error(`${context} JSON parse error:`, msg);
    res.status(502).json({
      success: false,
      error: 'أعاد الذكاء الاصطناعي استجابة غير مكتملة. يرجى المحاولة مرة أخرى بصورة أوضح.',
      detail: msg,
    });
    return;
  }

  console.error(`${context} error:`, error);
  res.status(status >= 400 && status < 600 ? status : 500).json({
    success: false,
    error: fallbackMessage,
    detail: msg,
  });
}

export function createApiApp() {
  const app = express();
  app.use(express.json({ limit: '50mb' }));

  // Health check
  app.get('/api/health', (_req, res) => {
    res.json({ ok: true });
  });

  // Extract vehicle & customs data from Customs Declaration image (البيان الجمركي)
  app.post('/api/extract/customs', async (req, res) => {
    try {
      const { imageBase64, mimeType } = req.body ?? {};
      const parsed = parseBase64Payload(imageBase64, mimeType || 'image/jpeg');
      const ai = getAiClient();

      const rawData = await generateJsonWithFallback(
        ai,
        {
          model: 'gemini-4-hydrogen',
          contents: {
            parts: [
              {
                inlineData: {
                  mimeType: parsed.mimeType,
                  data: parsed.data,
                },
              },
              {
                text:
                  'اقرأ هذه الصورة الخاصة بالبيان الجمركي للمركبة (حتى إن كانت مائلة أو مدورة) ودقّق كل خانة وجدول قبل كتابة النتيجة. ' +
                  'طابق كل عنوان خانة مع القيمة المكتوبة بجانبه أو تحته مباشرة دون خلط الخانات المتجاورة ودون أي تخمين:\n' +
                  '- declarationNumber: رقم البيان الجمركي فقط (المطبوع بجانب خانة رقم البيان/القيد، لا تخلطه مع الرقم الضريبي أو المرجع أو رقم السند) بالأرقام الإنجليزية 0-9.\n' +
                  '- declarationDate: تاريخ البيان الجمركي بجانب خانة تاريخ البيان بصيغة YYYY-MM-DD بالأرقام الإنجليزية 0-9.\n' +
                  '- customsPort: اسم الدائرة أو المنفذ الجمركي (مثل جمرك شحن، جمرك الوديعة، جمرك تعز، جمرك ذمار، جمرك عدن) كما هو مكتوب.\n' +
                  '- make: الماركة / الصانع بالعربية الدقيقة (مثل تويوتا، هيونداي، كيا، نيسان) من خانة الماركة/الصنف.\n' +
                  '- model: نوع / موديل المركبة بالعربية الدقيقة (مثل هايلوكس، كورولا، لاندكروزر، توسان، ايلانترا) بدون سنة الصنع.\n' +
                  '- trim: القيمة أو الرمز أو الرقم المكتوب داخل خانة (الطراز) تحديداً؛ إذا كانت خانة الطراز فارغة أعد "".\n' +
                  '- year: سنة الصنع المكونة من 4 أرقام إنجليزية فقط (مثل 2022).\n' +
                  '- vin: رقم القاعدة / الهيكل / الشاصي بدقة حرفاً بحرف بالأحرف اللاتينية الكبيرة A-Z والأرقام 0-9 بدون مسافات (17 خانة في المركبات القياسية؛ تذكر أن VIN القياسي من 17 خانة لا يحتوي أبداً على الحروف I أو O أو Q بل 1 و 0، ودقق بين 5/S و 8/B و 2/Z).\n' +
                  '- engineNumber: رقم المحرك / الماكينة بدقة كاملة كما هو مدون بالأحرف الكبيرة والأرقام بدون مسافات.\n' +
                  '- color: اللون الحقيقي المكتوب في خانة (اللون / Color) بالعربية الدقيقة (مثل أبيض، أبيض لؤلؤي، فضي، رمادي، أسود، أحمر، أزرق، ذهبي، بيج).\n' +
                  '- cylinders: عدد الأسطوانات / السلندر أو السعة كما هو مدون في البيان.\n' +
                  '- fuelType: نوع الوقود المدون بالعربية (مثل بنزين، ديزل، هايبرد، كهرباء).\n' +
                  'قاعدة إلزامية: أي خانة غير ظاهرة بوضوح أو صورة فارغة/لا تحتوي على بيان جمركي أعد لها "".',
              },
            ],
          },
          config: {
            systemInstruction:
              'أنت نظام تدقيق ومطابقة بصرية عالي الدقة (OCR) للبيانات الجمركية اليمنية. راجع موقع كل حقل داخل الجدول وتأكد من صحة كل حرف ورقم (خاصة رقم الشاصي VIN ورقم البيان الجمركي ورقم المحرك واللون والطراز) قبل إخراج JSON. يُمنع التخمين أو التعبئة من الذاكرة؛ أعد "" لأي حقل غير واضح أو غير موجود.',
            thinkingConfig: { thinkingLevel: ThinkingLevel.MEDIUM },
            seed: 42,
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                declarationNumber: { type: Type.STRING, description: 'رقم البيان الجمركي من خانة رقم البيان بالأرقام الإنجليزية' },
                declarationDate: { type: Type.STRING, description: 'تاريخ البيان الجمركي بصيغة YYYY-MM-DD' },
                customsPort: { type: Type.STRING, description: 'اسم المنفذ أو الدائرة الجمركية' },
                make: { type: Type.STRING, description: 'ماركة المركبة الظاهرة في الصورة بالعربية' },
                model: { type: Type.STRING, description: 'نوع أو موديل المركبة الظاهر في الصورة بالعربية' },
                trim: { type: Type.STRING, description: 'الرقم أو الرمز المدون حرفياً في خانة الطراز فقط' },
                year: { type: Type.STRING, description: 'سنة الصنع المكونة من أربعة أرقام إنجليزية' },
                vin: { type: Type.STRING, description: 'رقم الهيكل أو الشاصي VIN بدقة كاملة بالأحرف الكبيرة بدون مسافات' },
                engineNumber: { type: Type.STRING, description: 'رقم المحرك كما هو في المستند بدون مسافات' },
                color: { type: Type.STRING, description: 'اللون الفعلي المكتوب في خانة اللون بالبيان الجمركي بالعربية' },
                cylinders: { type: Type.STRING, description: 'عدد الأسطوانات أو السعة اللترية' },
                fuelType: { type: Type.STRING, description: 'نوع الوقود المدون في المستند بالعربية' },
              },
              required: [
                'declarationNumber',
                'declarationDate',
                'customsPort',
                'make',
                'model',
                'trim',
                'year',
                'vin',
                'engineNumber',
                'color',
                'cylinders',
                'fuelType',
              ],
            },
          },
        },
        'customs'
      );

      const data = sanitizeCustomsData(rawData);
      res.json({ success: true, data });
    } catch (error: any) {
      handleAiRouteError(
        res,
        error,
        'تعذر تحليل صورة البيان الجمركي، يرجى التأكد من وضوح الصورة والمحاولة مجدداً.',
        'Customs extraction'
      );
    }
  });

  // Extract owner or witness identity card data (صورة البطاقة الشخصية)
  app.post('/api/extract/id-card', async (req, res) => {
    try {
      const { imageBase64, mimeType, role } = req.body ?? {};
      const parsed = parseBase64Payload(imageBase64, mimeType || 'image/jpeg');
      const ai = getAiClient();

      const roleLabel = role === 'witness' ? 'الشاهد أو المعرّف' : 'المالك';
      const rawData = await generateJsonWithFallback(
        ai,
        {
          model: 'gemini-4-hydrogen',
          contents: {
            parts: [
              {
                inlineData: {
                  mimeType: parsed.mimeType,
                  data: parsed.data,
                },
              },
              {
                text:
                  `اقرأ صورة بطاقة الهوية (أو الجواز) الخاصة بـ (${roleLabel}) بدقة متناهية حتى لو كانت الصورة مائلة أو مدورة، وميّز النص المطبوع عن النقش والزخارف الخلفية:\n` +
                  '- fullName: الاسم الكامل كما هو مطبوع حرفاً بحرف (الاسم + الأب + الجد + اللقب بالترتيب الصحيح وبمسافة واحدة، مع الدقة التامة في الهمزات والنقاط مثل د/ذ، ر/ز، س/ش، ع/غ، ج/ح/خ).\n' +
                  '- nationalId: الرقم الوطني / رقم البطاقة بدقة تامة بالأرقام الإنجليزية 0-9 مع الحفاظ على جميع الأصفار في البداية (غالباً 11 رقماً في البطاقة اليمنية؛ لا تخلطه برقم القيد أو الرقم التسلسلي أسفل البطاقة).\n' +
                  '- idType: نوع الوثيقة (بطاقة شخصية، بطاقة شخصية ذكية، جواز سفر).\n' +
                  '- bloodType: فصيلة الدم إن ظهرت (بصيغة مثل A+ أو O+ أو B+ أو AB+ أو O- مع الانتباه لعلامة + أو -)، وإلا "".\n' +
                  '- birthDate: تاريخ الميلاد بصيغة YYYY-MM-DD بالأرقام الإنجليزية (من خانة تاريخ الميلاد فقط وليس تاريخ الإصدار أو الانتهاء).\n' +
                  '- birthPlace: محل / مكان الميلاد كما هو مكتوب بجانب خانة محل الميلاد.\n' +
                  '- issuePlace: جهة / مكان الإصدار كما هو مكتوب بجانب خانة مكان/جهة الإصدار (لا تنسخ محل الميلاد إلى هنا إلا إذا كان متطابقاً فعلاً في البطاقة).\n' +
                  '- nationality: الجنسية كما هي مدونة (مثل يمني).\n' +
                  '- cardAddress: العنوان المدون على البطاقة إن ظهر، وإلا "".\n' +
                  'قاعدة صارمة: إذا كانت الصورة فارغة، غير مقروءة، أو لا تحتوي على هوية فعلية فأعد "" لجميع الحقول دون أي تخمين.',
              },
            ],
          },
          config: {
            systemInstruction:
              'أنت نظام تدقيق بصرية عالي الدقة (OCR) للبطاقات الشخصية اليمنية والهويات الوطنية. تحقق من تطابق كل رقم في الرقم الوطني وكل حرف في الاسم الرباعي وتاريخ الميلاد ومكان الإصدار مقارنة بالصورة قبل إرجاع JSON. يُمنع منعاً باتاً اختراع أي بيانات غير مرئية؛ أعد "" لأي حقل غير واضح أو غير موجود.',
            thinkingConfig: { thinkingLevel: ThinkingLevel.MEDIUM },
            seed: 42,
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                fullName: { type: Type.STRING, description: 'الاسم الكامل المرئي حرفياً في البطاقة أو ""' },
                nationalId: { type: Type.STRING, description: 'الرقم الوطني أو رقم البطاقة المرئي بالأرقام الإنجليزية مع الحفاظ على الأصفار البادئة أو ""' },
                idType: { type: Type.STRING, description: 'نوع الهوية المرئي في المستند أو ""' },
                bloodType: { type: Type.STRING, description: 'فصيلة الدم المرئية بصيغة مثل A+ أو ""' },
                birthDate: { type: Type.STRING, description: 'تاريخ الميلاد المرئي بصيغة YYYY-MM-DD أو ""' },
                birthPlace: { type: Type.STRING, description: 'مكان الميلاد المرئي أو ""' },
                issuePlace: { type: Type.STRING, description: 'مكان/جهة الإصدار المرئي أو ""' },
                nationality: { type: Type.STRING, description: 'الجنسية المرئية أو ""' },
                cardAddress: { type: Type.STRING, description: 'العنوان المرئي في البطاقة أو ""' },
              },
              required: [
                'fullName',
                'nationalId',
                'idType',
                'bloodType',
                'birthDate',
                'birthPlace',
                'issuePlace',
                'nationality',
                'cardAddress',
              ],
            },
          },
        },
        'id-card'
      );

      const data = sanitizeIdCardData(rawData);
      res.json({ success: true, data });
    } catch (error: any) {
      handleAiRouteError(
        res,
        error,
        'تعذر استخراج بيانات البطاقة، يرجى التأكد من وضوح الصورة.',
        'ID card extraction'
      );
    }
  });

  // Extract license plate number and type from plate photo (صورة لوحة السيارة)
  app.post('/api/extract/plate', async (req, res) => {
    try {
      const { imageBase64, mimeType } = req.body ?? {};
      const parsed = parseBase64Payload(imageBase64, mimeType || 'image/jpeg');
      const ai = getAiClient();

      const rawData = await generateJsonWithFallback(
        ai,
        {
          model: 'gemini-4-hydrogen',
          contents: {
            parts: [
              {
                inlineData: {
                  mimeType: parsed.mimeType,
                  data: parsed.data,
                },
              },
              {
                text:
                  'اقرأ رقم لوحة السيارة والمنطقة/المحافظة من الصورة بدقة تامة، وحدد لون وفئة اللوحة بدقة (private للخصوصي ذات اللون الأزرق/الأبيض، وtransport للنقل ذات اللون الأحمر، أو unknown إذا لم يظهر). ' +
                  'قاعدة صارمة جداً: إذا كانت الصورة فارغة، بيضاء، غير مقروءة، أو لا تظهر فيها لوحة مركبة فعلية، أعد "" لـ plateNumber و plateRegion و "unknown" لـ detectedCategory ولا تخترع أي رقم أو دولة من عندك نهائياً.',
              },
            ],
          },
          config: {
            systemInstruction:
              'أنت نظام تدقيق بصرية (OCR) للوحات المركبات. استخرج فقط الأرقام والحروف ولون الفئة الظاهرة فعلياً في الصورة. يُمنع منعاً باتاً اختراع أرقام لوحات أو أسماء دول إذا كانت الصورة فارغة أو غير واضحة — في هذه الحالة أعد "" و "unknown".',
            thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                plateNumber: { type: Type.STRING, description: 'رقم وحروف لوحة السيارة المرئية في الصورة أو ""' },
                plateRegion: { type: Type.STRING, description: 'المحافظة أو الرمز المرئي على اللوحة أو ""' },
                detectedCategory: {
                  type: Type.STRING,
                  description: 'private إذا كانت لوحة خصوصي، transport إذا كانت لوحة نقل حمراء، أو unknown',
                },
              },
              required: ['plateNumber', 'plateRegion', 'detectedCategory'],
            },
          },
        },
        'plate'
      );

      const data = normalizeExtractedFields(rawData, ['plateNumber', 'plateRegion']);
      if (data.detectedCategory !== 'private' && data.detectedCategory !== 'transport') {
        data.detectedCategory = 'unknown';
      }
      res.json({ success: true, data });
    } catch (error: any) {
      handleAiRouteError(
        res,
        error,
        'تعذر قراءة رقم اللوحة من الصورة.',
        'Plate extraction'
      );
    }
  });

  const MIN_RETENTION_MS = 48 * 60 * 60 * 1000;
  const computeRetainUntil = (baseIso?: string) => {
    const baseMs = baseIso ? Date.parse(baseIso) : Date.now();
    const safeBase = Number.isNaN(baseMs) ? Date.now() : baseMs;
    return new Date(safeBase + MIN_RETENTION_MS).toISOString();
  };
  const withRetention = (rec: any) => ({
    ...rec,
    retainUntil: rec.retainUntil || computeRetainUntil(rec.updatedAt || rec.createdAt),
  });

  // List all saved vehicle registrations
  app.get('/api/registrations', (_req, res) => {
    const records = readRegistrations().map(withRetention);
    res.json({ success: true, records });
  });

  // Sync missing archived records from browser IndexedDB backup (preserves 48h+ retention across server restarts)
  app.post('/api/registrations/sync', (req, res) => {
    const incoming = Array.isArray(req.body?.records) ? req.body.records : [];
    const existing = readRegistrations().map(withRetention);
    const byId = new Map<string, any>();

    for (const rec of existing) {
      if (rec?.id) byId.set(rec.id, rec);
    }

    let addedOrUpdated = false;
    for (const rec of incoming) {
      if (!rec?.id || !rec?.plateNumber || !rec?.owner?.fullName) continue;
      const cur = byId.get(rec.id);
      if (!cur) {
        byId.set(rec.id, withRetention(rec));
        addedOrUpdated = true;
      } else {
        const curUpdated = Date.parse(cur.updatedAt || cur.createdAt || '') || 0;
        const incUpdated = Date.parse(rec.updatedAt || rec.createdAt || '') || 0;
        if (incUpdated > curUpdated) {
          byId.set(rec.id, withRetention({ ...cur, ...rec }));
          addedOrUpdated = true;
        }
      }
    }

    const merged = Array.from(byId.values()).sort(
      (a, b) => (Date.parse(b.createdAt || '') || 0) - (Date.parse(a.createdAt || '') || 0)
    );
    if (addedOrUpdated) {
      writeRegistrations(merged);
    }
    res.json({ success: true, records: merged });
  });

  // Create & save a new registration (retained for at least 48 hours)
  app.post('/api/registrations', (req, res) => {
    const body = req.body ?? {};
    if (!body.plateNumber || !body.owner?.fullName) {
      res.status(400).json({
        success: false,
        error: 'يرجى إدخال رقم السيارة والاسم الكامل للمالك على الأقل قبل الحفظ.',
      });
      return;
    }

    const records = readRegistrations();
    const now = new Date().toISOString();
    const nextNum = records.length + 1;
    const yearStr = new Date().getFullYear();
    const serialNumber = `REG-${yearStr}-${String(nextNum).padStart(4, '0')}`;

    const newRecord = {
      ...body,
      id: `reg-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      serialNumber,
      createdAt: now,
      updatedAt: now,
      retainUntil: computeRetainUntil(now),
    };

    const updated = [newRecord, ...records];
    writeRegistrations(updated);
    res.status(201).json({ success: true, record: newRecord });
  });

  // Update existing registration (extends retention to at least 48h from update)
  app.put('/api/registrations/:id', (req, res) => {
    const { id } = req.params;
    const body = req.body ?? {};
    const records = readRegistrations();
    const idx = records.findIndex((r) => r.id === id);
    const now = new Date().toISOString();

    if (idx === -1) {
      if (body.plateNumber && body.owner?.fullName) {
        const restoredRecord = {
          ...body,
          id,
          serialNumber: body.serialNumber || `REG-${new Date().getFullYear()}-${String(records.length + 1).padStart(4, '0')}`,
          createdAt: body.createdAt || now,
          updatedAt: now,
          retainUntil: computeRetainUntil(now),
        };
        writeRegistrations([restoredRecord, ...records]);
        res.json({ success: true, record: restoredRecord });
        return;
      }
      res.status(404).json({ success: false, error: 'السجل غير موجود.' });
      return;
    }

    const existingRetainMs = Date.parse(records[idx].retainUntil || '') || 0;
    const nextRetainMs = Math.max(existingRetainMs, Date.parse(now) + MIN_RETENTION_MS);

    const updatedRecord = {
      ...records[idx],
      ...body,
      id: records[idx].id,
      serialNumber: records[idx].serialNumber,
      createdAt: records[idx].createdAt,
      updatedAt: now,
      retainUntil: new Date(nextRetainMs).toISOString(),
    };
    records[idx] = updatedRecord;
    writeRegistrations(records);
    res.json({ success: true, record: updatedRecord });
  });

  // Delete registration (enforces minimum 48-hour retention lock)
  app.delete('/api/registrations/:id', (req, res) => {
    const { id } = req.params;
    const records = readRegistrations();
    const target = records.find((r) => r.id === id);
    if (!target) {
      res.status(404).json({ success: false, error: 'السجل غير موجود.' });
      return;
    }

    const retainMs = target.retainUntil
      ? Date.parse(target.retainUntil)
      : (Date.parse(target.updatedAt || target.createdAt || '') || Date.now()) + MIN_RETENTION_MS;
    const remainingMs = retainMs - Date.now();
    if (remainingMs > 0) {
      const remainingHours = Math.ceil(remainingMs / (60 * 60 * 1000));
      res.status(403).json({
        success: false,
        error: `لا يمكن حذف الاستمارة قبل مرور 48 ساعة على حفظها (متبقي حوالي ${remainingHours} ساعة).`,
      });
      return;
    }

    const filtered = records.filter((r) => r.id !== id);
    writeRegistrations(filtered);
    res.json({ success: true });
  });

  // Return JSON on Express body-parser or payload-size errors
  app.use((err: any, _req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (!err) return next();
    const status = Number(err.status || err.statusCode || 500);
    if (err.type === 'entity.too.large' || status === 413) {
      res.status(413).json({
        success: false,
        error: 'حجم الصورة كبير جداً. يرجى اختيار صورة أصغر والمحاولة مجدداً.',
      });
      return;
    }
    res.status(status).json({
      success: false,
      error: 'تعذر قراءة بيانات الطلب على الخادم.',
    });
  });

  return app;
}

async function startServer() {
  const app = createApiApp();

  // Vite dev middleware or production static serving
  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Server running on http://localhost:${PORT}`);
  });
}

if (!process.env.VERCEL) {
  startServer().catch((err) => {
    console.error('Failed to start server:', err);
    process.exit(1);
  });
}
