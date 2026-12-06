"""Direct server-side HTTP client for the Zhihu Open Platform API.

Every network read goes through ``ZhihuSource._request`` using the player's own
Access Secret (``Authorization: Bearer <secret>`` + ``X-Request-Timestamp``).
There is no CLI / subprocess dependency and no fallback to a shared developer
credential. Secrets are never included in exceptions, logs, or string forms.
"""
from datetime import datetime, timezone
from hashlib import sha256
import json
import socket
import time
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode
from urllib.request import Request, urlopen


PROVIDER = 'zhihu'
DEFAULT_BASE_URL = 'https://developer.zhihu.com'
MAX_RESPONSE_BYTES = 1024 * 1024

TOPIC_KEYWORDS = {
    '自然': ['植物', '钓鱼', '鸟', '自然', '花', '天气', '气候', '温度', '高温', '暖冬', '季节'],
    '生活': ['生活', '做饭', '食物', '休息'],
    '科技': ['科技', 'AI', '芯片', '人工智能'],
    '文化': ['文化', '书', '艺术'],
}


class SourceError(ValueError):
    """A read that did not yield material. ``kind`` says why, ``source`` says from where."""

    def __init__(self, message, *, source=PROVIDER, kind='unavailable', code=None):
        super().__init__(message)
        self.source = source
        self.kind = kind
        self.code = code


def fingerprint(text):
    """Content fingerprint of a material (Z19: a corrected source is a new version, never a relabel)."""
    return sha256((text or '').encode('utf-8')).hexdigest()[:16]


def mask_secret(secret):
    """Return a non-reversible masked display hint for a credential."""
    clean = str(secret or '').strip()
    if len(clean) >= 8:
        return f'••••{clean[-4:]}'
    return '••••'


def classify_failure(reply=None, error=None, http_status=None):
    """Map an HTTP/API reply or python-level failure to a stable error kind."""
    if isinstance(error, (TimeoutError, socket.timeout)):
        return 'timeout'
    if isinstance(error, URLError) and isinstance(getattr(error, 'reason', None), (TimeoutError, socket.timeout)):
        return 'timeout'
    code = None
    message = ''
    if isinstance(reply, dict):
        code = reply.get('Code')
        message = str(reply.get('Message') or reply.get('msg') or '')
    text = f'{code} {message}'
    if (
        code in (20001, 401, 403)
        or http_status in (401, 403)
        or '鉴权' in message
        or '登录' in message
        or '授权' in message
        or 'token' in message.lower()
        or 'secret' in message.lower()
        or 'unauthor' in message.lower()
    ):
        return 'auth'
    if (
        code in (30001, 429)
        or http_status == 429
        or '429' in text
        or '频率' in message
        or '限流' in message
        or '额度' in message
        or 'too many' in message.lower()
    ):
        return 'rate_limited'
    if isinstance(error, (URLError, OSError)):
        return 'offline'
    if isinstance(error, (ValueError, KeyError, TypeError)):
        return 'unavailable'
    return 'unavailable'


def question_url(url):
    """Canonical question link (answers are folded to their question)."""
    parts = str(url or '').split('?')[0].split('#')[0]
    marker = '/answer/'
    return parts.split(marker)[0] if marker in parts else parts


def filter_topics(raw, interests):
    """Score and select at most 3 topics by interest keywords; returns normalized material dicts."""
    return rank_topics(raw, interests)[:3]


def rank_topics(raw, interests, exclude=()):
    """All readable topics ordered by interest score (newest first on ties), minus ``exclude`` ids."""
    scored = []
    for position, material in enumerate(raw):
        if not isinstance(material, dict) or material.get('id') in exclude:
            continue
        title = material.get('title', '')
        content = material.get('content', '')
        score = sum(any(word in title + content for word in TOPIC_KEYWORDS.get(i, [i])) for i in interests)
        scored.append({**material, 'score': score, '_position': position})
    scored.sort(key=lambda m: (-m['score'], m['_position']))
    return [{k: v for k, v in m.items() if k != '_position'} for m in scored]


class ZhihuSource:
    """Direct HTTPS client for Zhihu Open Platform APIs using a player's own Access Secret."""

    def __init__(self, access_secret, *, base_url=DEFAULT_BASE_URL, timeout=12.0):
        clean = str(access_secret or '').strip()
        if not clean:
            raise SourceError('请先填写有效的知乎 Access Secret。', source=PROVIDER, kind='auth')
        self._access_secret = clean
        self.base_url = str(base_url or DEFAULT_BASE_URL).rstrip('/')
        self.timeout = float(timeout)
        self.last_error = None

    def __repr__(self):
        return f'ZhihuSource(base_url={self.base_url!r}, hint={mask_secret(self._access_secret)!r})'

    __str__ = __repr__

    def _request(self, path, params=None, timeout=None):
        """Send an authenticated GET request to the Zhihu Open Platform HTTP API."""
        query_str = urlencode(params) if params else ''
        url = f'{self.base_url}{path}'
        if query_str:
            url = f'{url}?{query_str}'
        headers = {
            'Authorization': f'Bearer {self._access_secret}',
            'X-Request-Timestamp': str(int(time.time())),
            'Content-Type': 'application/json',
            'Accept': 'application/json',
            'User-Agent': 'LifeOfAFish/1.0',
        }
        req = Request(url, headers=headers, method='GET')
        reply, error, http_status = None, None, None
        try:
            with urlopen(req, timeout=self.timeout if timeout is None else float(timeout)) as resp:
                http_status = getattr(resp, 'status', 200)
                raw = resp.read(MAX_RESPONSE_BYTES + 1)
                if len(raw) > MAX_RESPONSE_BYTES:
                    error = ValueError('response too large')
                else:
                    reply = json.loads(raw.decode('utf-8-sig'))
                    if not isinstance(reply, dict) or reply.get('Code') != 0:
                        error = ValueError('api code')
        except HTTPError as exc:
            http_status = exc.code
            error = exc
            try:
                body = exc.read(64 * 1024)
                parsed = json.loads(body.decode('utf-8-sig')) if body else None
                if isinstance(parsed, dict):
                    reply = parsed
            except Exception:
                pass
        except (URLError, OSError, TimeoutError, socket.timeout, ValueError, KeyError, TypeError) as exc:
            error = exc

        if error is not None:
            kind = classify_failure(reply, error, http_status=http_status)
            code = reply.get('Code') if isinstance(reply, dict) else http_status
            self.last_error = {'source': PROVIDER, 'kind': kind, 'code': code}
            if kind == 'auth':
                msg = '知乎 Access Secret 校验未通过或已失效，请在开放平台核对后重新连接。'
            elif kind == 'rate_limited':
                msg = '知乎 API 当前触发频率限制或额度已用尽，请稍后再试。'
            elif kind == 'timeout':
                msg = '连接知乎开放平台超时，请稍后再试。'
            elif kind == 'offline':
                msg = '暂时无法连接到知乎开放平台，请检查网络后再试。'
            else:
                msg = '这次没有读到知乎材料，已有见闻仍保留。'
            raise SourceError(msg, source=PROVIDER, kind=kind, code=code)
        self.last_error = None
        return reply

    def check_quota(self, api_ids=None):
        """Validate the Access Secret via the official quota API without consuming business quota."""
        params = {}
        if api_ids:
            if isinstance(api_ids, str):
                params['APIIDs'] = api_ids
            else:
                params['APIIDs'] = ','.join(str(x).strip() for x in api_ids if str(x).strip())
        reply = self._request('/api/v1/quota', params=params or None, timeout=10.0)
        data = reply.get('Data')
        if not isinstance(data, list):
            raise SourceError('知乎额度接口返回格式异常，请稍后重试。', source=PROVIDER, kind='unavailable')
        quotas = []
        for item in data:
            if not isinstance(item, dict):
                continue
            api_id = str(item.get('APIID') or '').strip()
            if not api_id:
                continue
            quotas.append({
                'api_id': api_id,
                'api_name': str(item.get('APIName') or api_id).strip(),
                'total': int(item.get('TotalQuota') or 0),
                'used': int(item.get('TotalUsed') or 0),
                'remaining': int(item.get('RemainingQuota') or 0),
            })
        return quotas

    def read(self, interests):
        """Fetch hot topics filtered by interests."""
        return filter_topics(self.read_hot_raw(), interests)

    def read_hot_raw(self, limit=30):
        """Fetch the raw hot list (all items, no interest filtering)."""
        reply = self._request('/api/v1/content/hot_list', params={'Limit': str(int(limit))})
        items = (reply.get('Data') or {}).get('Items')
        if not isinstance(items, list):
            raise SourceError('这次没有读到知乎材料，已有见闻仍保留。', source=PROVIDER, kind='unavailable')
        retrieved_at = datetime.now(timezone.utc).isoformat(timespec='seconds')
        raw = []
        for item in items:
            if not isinstance(item, dict):
                continue
            url = question_url(item.get('Url', item.get('url', '')))
            title = str(item.get('Title', item.get('title', ''))).strip()[:220]
            content = str(item.get('Summary', item.get('summary', ''))).strip()[:2000]
            if not url.startswith('https://www.zhihu.com/question/') or not title:
                continue
            raw.append({
                'title': title,
                'url': url,
                'content': content,
                'id': 'zhihu-' + sha256(url.encode()).hexdigest()[:16],
                'type': 'hot_summary',
                'kind': 'hot_summary',
                'provider': PROVIDER,
                'retrieved_at': retrieved_at,
                'fingerprint': fingerprint(title + '\n' + content),
            })
        if not raw:
            raise SourceError('知乎返回了热榜，但这次没有可读取的摘要。', source=PROVIDER, kind='empty')
        return raw

    def read_answers(self, question_url_, limit=2):
        """Read a question's answer summaries (server-provided Summary + Url)."""
        reply = self._request(
            '/api/v1/content/question_answers',
            params={'QuestionUrl': str(question_url_), 'Offset': '0', 'Limit': str(int(limit))},
        )
        items = (reply.get('Data') or {}).get('Items')
        if not isinstance(items, list):
            raise SourceError('这次没有读到回答摘要，已有见闻仍保留。', source=PROVIDER, kind='unavailable')
        retrieved_at = datetime.now(timezone.utc).isoformat(timespec='seconds')
        answers = []
        for item in items:
            if not isinstance(item, dict):
                continue
            url = str(item.get('Url') or '').split('?')[0].split('#')[0]
            summary = str(item.get('Summary') or '').strip()[:2000]
            if not url.startswith('https://www.zhihu.com/question/') or not summary:
                continue
            answers.append({
                'id': 'zhihu-ans-' + sha256(url.encode()).hexdigest()[:16],
                'type': 'answer_summary',
                'kind': 'answer_summary',
                'provider': PROVIDER,
                'url': url,
                'question_url': question_url(url),
                'title': '',
                'content': summary,
                'content_token': item.get('ContentToken', ''),
                'retrieved_at': retrieved_at,
                'fingerprint': fingerprint(summary),
            })
        if not answers:
            raise SourceError('这个问题暂时没有可读取的回答摘要。', source=PROVIDER, kind='empty')
        return answers

    def search(self, query, count=5):
        """Read a zhihu search result list (read-only, public topic words only)."""
        clean_q = str(query or '').strip()
        if not clean_q:
            raise SourceError('搜索关键词不能为空。', source=PROVIDER, kind='unavailable')
        reply = self._request(
            '/api/v1/content/zhihu_search',
            params={'Query': clean_q, 'Count': str(max(1, min(10, int(count))))},
        )
        return reply.get('Data') or {}

    def search_results(self, query, count=3):
        """Normalized search results; ``query`` must be a public topic word list."""
        data = self.search(query, count)
        retrieved_at = datetime.now(timezone.utc).isoformat(timespec='seconds')
        results = []
        for item in (data or {}).get('Items') or []:
            if not isinstance(item, dict):
                continue
            raw_url = str(item.get('Url') or item.get('url') or '').split('?')[0].split('#')[0]
            url = question_url(raw_url)
            title = str(item.get('Title') or item.get('title') or '').strip()[:220]
            content = str(item.get('ContentText') or item.get('Summary') or '').strip()[:800]
            if not title:
                continue
            if not (
                url.startswith('https://www.zhihu.com/question/')
                or url.startswith('https://www.zhihu.com/answer/')
                or url.startswith('https://zhuanlan.zhihu.com/p/')
            ):
                continue
            results.append({
                'id': 'zhihu-search-' + sha256(url.encode()).hexdigest()[:16],
                'type': 'search_result',
                'kind': 'search_result',
                'provider': PROVIDER,
                'title': title,
                'url': url,
                'content': content,
                'author': str(item.get('AuthorName') or '').strip()[:80],
                'retrieved_at': retrieved_at,
                'fingerprint': fingerprint(title + '\n' + content),
            })
        return results

    def verify_answer(self, url):
        """Read back one named answer so a player-supplied link counts only when its text was actually fetched."""
        target = str(url).split('?')[0].split('#')[0]
        if not target.startswith('https://www.zhihu.com/question/') or '/answer/' not in target:
            return None
        try:
            for answer in self.read_answers(question_url(target), limit=20):
                if answer['url'] == target:
                    return answer
        except SourceError:
            return None
        return None
