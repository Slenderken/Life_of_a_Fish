"""What a resident actually read, what she made of it, and what she did about it.

Rules that matter more than any prompt:
* A view may only cite materials this character really read (``materials`` by id).
* A player's hypothesis, objection or preference is stored with ``speaker='player'``
  and never becomes a fact; only a fetched, verified source can revise a view.
* "I did it because of that reading" needs an intention bound to the real activity
  (``planned_insight_id``) that then completed successfully; a same-action activity
  chosen for another reason is just something she also did.
* Nothing here performs IO. The world passes a ``verifier`` only when a public link
  has to be read back, and a ``model`` only when one is configured.
"""
from copy import deepcopy
from datetime import datetime, timedelta, timezone
from hashlib import sha256
import re


ZONE = timezone(timedelta(hours=8))
PROVIDER_LABELS = {'zhihu': '知乎', 'wiki': '中文维基百科', 'spaceflight': '航天新闻', 'unknown': '未记录来源'}
WHO_LABELS = {'hot_summary': '题面摘要', 'answer_summary': '一条回答的摘要', 'extract': '百科导言',
              'article': '一篇报道的摘要', 'search_result': '一条搜索结果', 'unknown': '一份旧材料'}
KINDS = {'hot_summary', 'answer_summary', 'extract', 'article', 'search_result'}
ACTION_LABELS = {'fishing': '去池边钓一次鱼', 'tend_garden': '去盆栽角看一眼',
                 'prepare_meal': '照着备一次饭', 'rest': '留一段歇息'}
ACTION_SHORT = {'fishing': '去池边坐坐', 'tend_garden': '照料盆栽', 'prepare_meal': '自己做饭', 'rest': '歇一会儿'}
# Same cue table and priority as resident.remember, so an intention never names an action
# the ordinary reader would not have considered.
CUES = [
    ('fishing', ('钓鱼', '垂钓')),
    ('prepare_meal', ('做饭', '食材', '菜谱')),
    ('tend_garden', ('植物', '浇水', '园艺')),
    ('rest', ('休息', '睡眠')),
]
DOUBT_MARKERS = ('并不准确', '不准确', '质疑', '存疑', '信源', '出处', '未经证实', '有待证实', '不实', '夸大',
                 '谣言', '是否真实', '真的吗', '有误', '并不', '拿不到', '无法证实')
CONFIRM_MARKERS = ('实测', '气象站', '观测', '监测', '官方', '通报', '已确认', '数据来源')
DEFAULT_PROFILE = {'curiosity': .6, 'sociability': .5, 'diligence': .6, 'flexibility': .5}
WANT_TTL = 36 * 3600


def day_of(at):
    return datetime.fromtimestamp(at, ZONE).date().isoformat()


def short(title, limit=22):
    title = str(title or '').strip()
    return title if len(title) <= limit else title[:limit] + '…'


def provider_of(material):
    provider = material.get('provider')
    url = str(material.get('url') or '')
    host = url.split('/')[2].lower() if '//' in url and len(url.split('/')) > 2 else ''
    if provider == 'zhihu':
        return 'zhihu' if ('zhihu.com' in host) else 'unknown'
    if provider == 'wiki':
        return 'wiki' if ('wikipedia.org' in host) else 'unknown'
    if provider in PROVIDER_LABELS and provider != 'unknown':
        return provider
    return 'unknown'


def normalize(material):
    """Fill the evidence fields of a material; unknown origin stays ``unknown`` (never relabelled)."""
    if not isinstance(material, dict):
        return None
    text, title, url = (material.get('content', material.get('excerpt', '')), material.get('title', ''), material.get('url', ''))
    if not all(isinstance(value, str) for value in (text, title, url)):
        return None
    kind = material.get('kind') or material.get('type')
    question = material.get('question_url') or (url.split('/answer/')[0] if '/answer/' in url else url)
    return {
        'id': material['id'], 'title': title.strip()[:220], 'url': url,
        'question_url': question.split('?')[0].split('#')[0],
        'content': text.strip()[:2000],
        'kind': kind if kind in KINDS else 'unknown',
        'provider': provider_of(material),
        'retrieved_at': material.get('retrieved_at', ''),
        'fingerprint': material.get('fingerprint') or sha256(text.strip().encode('utf-8')).hexdigest()[:16],
        'legacy': not material.get('provider'),
    }


def _snippet(content, limit=56):
    """A verbatim lead of the material: the first full sentence, or its opening characters."""
    text = str(content or '').strip()
    if not text:
        return ''
    cut = len(text)
    for index, char in enumerate(text):
        if index >= 6 and char in '。！？！?\n':
            cut = index + 1
            break
    return text[:min(cut, limit)]


def derive_points(materials):
    points = []
    for material in materials:
        if material is None:
            continue
        quote = _snippet(material['content'])
        if not quote:
            continue
        points.append({
            'material_id': material['id'], 'who': material['kind'], 'provider': material['provider'],
            'url': material['url'], 'quote': quote, 'retrieved_at': material['retrieved_at'],
            'fingerprint': material['fingerprint'],
            'is_doubt': any(marker in material['content'] for marker in DOUBT_MARKERS),
            'is_confirmation': any(marker in material['content'] for marker in CONFIRM_MARKERS),
        })
    return points


def _experience_for(action, life):
    """Her own real record of this action, or None. Never another fish's record: ``life`` is her save."""
    records = [r for r in life.get('history', []) if r.get('action') == action and r.get('status') == 'completed']
    if not records:
        return None, None
    last = records[-1]
    if action == 'fishing':
        text = ('上次去池边是空手回来的' if last.get('outcome') == 'empty' else '上次在池边钓到过鱼')
    elif action == 'prepare_meal':
        text = '饭都是我自己做的，吃完再收拾的顺序我最清楚'
    elif action == 'tend_garden':
        text = '我自己的盆栽角还等着我去看'
    else:
        text = '这件事我亲手做过'
    return text, last.get('event_id') or 'life-' + str(last.get('id'))


def _interest_for(title, interests, keywords):
    for interest in interests:
        if any(word in title for word in keywords.get(interest, [interest])):
            return interest
    return None


def action_allowed(action, life):
    if action == 'tend_garden':
        return bool(life.get('venues'))
    return True


def choose_action(text, life):
    """The one existing action this reading could become, or None (no intention is a legal result)."""
    for action, words in CUES:
        if any(word in text for word in words) and action_allowed(action, life):
            return action
    return None


def _roll(character_id, topic_id):
    return int(sha256(f'{character_id}:{topic_id}'.encode('utf-8')).hexdigest()[:8], 16) / 0x100000000


def _rule_view(note):
    title, points = note['title'], note['points']
    if note['read_scope'] == 'title_only':
        return f"我只扫到过「{short(title)}」这个标题，回答没读，说不上细节。"
    answers = [p for p in points if p['who'] == 'answer_summary']
    sentences = [f"有个问题在聊「{short(title)}」。"]
    if answers:
        lead = answers[0]
        sentences.append(f"一位答主的摘要里说「{lead['quote']}」")
        if len(answers) > 1:
            sentences.append(f"另一条说「{answers[1]['quote']}」")
        sentences[-1] += '。'
    elif points:
        sentences.append(f"题面摘要里写着「{points[0]['quote']}」")
    doubt = next((p for p in points if p['is_doubt']), None)
    if doubt:
        sentences.append(f"读到{('第二条' if answers and doubt is not answers[0] else '后面')}才注意到，有人质疑题面这个说法到底有没有实证，我也想先弄清这一步。")
    else:
        sentences.append('里面的说法我还没法核实，先记着。')
    if note['care_reason']:
        sentences.append(f"{note['care_reason']}，所以多看了两眼。")
    return ''.join(sentences)


def form_opinion(materials, life, character, now, *, topic_id=None, model=None):
    """One reading note for one topic. ``model`` (when configured) proposes; rules always validate and fall back."""
    from .zhihu import TOPIC_KEYWORDS

    clean = [m for m in (normalize(m) for m in materials) if m]
    if not clean:
        return None
    main = next((m for m in clean if m['kind'] == 'hot_summary'), clean[0])
    topic_id = topic_id or main['id']
    answers = [m for m in clean if m['kind'] == 'answer_summary']
    scope = 'answers' if answers else 'title_only'
    usable = [main] + answers if scope == 'answers' else [main]
    points = derive_points(usable)
    profile = {**DEFAULT_PROFILE, **{k: v for k, v in (character.get('profile') or {}).items() if k in DEFAULT_PROFILE}}
    action = choose_action(main['title'] + main['content'], life)
    note = {
        'id': 'note-' + topic_id, 'topic_id': topic_id, 'title': main['title'], 'url': main['question_url'] or main['url'],
        'provider': main['provider'], 'read_scope': scope,
        'materials': [{'id': m['id'], 'kind': m['kind'], 'url': m['url'], 'provider': m['provider'],
                       'fingerprint': m['fingerprint'], 'retrieved_at': m['retrieved_at']} for m in usable],
        'points': points, 'read_at': now,
        'retrieved_at': max((m['retrieved_at'] for m in usable if m.get('retrieved_at')), default=''),
        'view': '', 'care_reason': None, 'care_kind': 'none', 'condition': None, 'question': None,
        'choice': 'none', 'action': action, 'why': None, 'origin': 'rules',
        'hypotheses': [], 'pushbacks': [], 'revisions': [], 'unverified_leads': [], 'local_results': [],
        'takeaway': None, 'self_label': None, 'background': [],
    }
    care, _event = _experience_for(action, life) if action else (None, None)
    if care:
        note.update(care_reason=care, care_kind='experience')
    else:
        interest = _interest_for(main['title'], life.get('interests') or [], TOPIC_KEYWORDS)
        if interest:
            note.update(care_reason=f'我对「{interest}」一向多看两眼', care_kind='interest')
    doubt = next((p for p in points if p['is_doubt']), None)
    if doubt:
        note['question'] = '题面这个说法有没有实证'
        note['condition'] = '如果后来有可靠来源证实题面的说法'
    if action:
        roll = _roll(character.get('id', 'fish'), topic_id)
        eager = .25 + .45 * profile['curiosity'] + .25 * profile['flexibility']
        if roll < eager:
            note.update(choice='try', why=f"想有空{ACTION_LABELS[action]}，看看是不是像摘要里说的那样")
        elif roll < eager + .25 and care:
            note.update(choice='keep', why='我想了想，还是照自己原来的做法来')
    note['view'] = _rule_view(note)
    if model is not None:
        proposal = _validated_model_note(model, clean, note, profile, [a for a, _ in CUES if action_allowed(a, life)], character=character)
        if proposal:
            note.update(proposal, origin='model')
    note['first_view'] = note['view']
    return note


def _validated_model_note(model, clean, note, profile, allowed_actions, *, character=None):
    """Accept a model proposal only when every citation is hers and every quote is verbatim."""
    try:
        payload = {
            'title': note['title'],
            'materials': [{'id': m['id'], 'kind': m['kind'], 'content': m['content']} for m in clean],
            'interests': (character or {}).get('interests') or note.get('interests') or [], 'profile': profile,
            'care_hint': note['care_reason'], 'allowed_actions': allowed_actions,
        }
        if isinstance(character, dict) and character.get('persona'):
            payload['persona'] = character['persona']
        proposal = model.reflect(payload)
    except Exception:
        return None
    if not isinstance(proposal, dict):
        return None
    texts = {m['id']: m['content'] for m in clean}
    meta = {m['id']: m for m in clean}
    points = []
    for item in proposal.get('points') or []:
        if not isinstance(item, dict) or item.get('material_id') not in texts:
            continue
        evidence = item.get('evidence')
        if not isinstance(evidence, str) or not evidence.strip() or evidence.strip() not in texts[item['material_id']]:
            continue
        material = meta[item['material_id']]
        quote = evidence.strip()[:80]
        points.append({**derive_points([{**material, 'content': quote}])[0], 'quote': quote})
    if not points or not isinstance(proposal.get('view'), str) or not proposal['view'].strip():
        return None
    choice = proposal.get('choice') if proposal.get('choice') in ('try', 'keep', 'none') else 'none'
    action = proposal.get('action')
    if choice == 'try' and action not in allowed_actions:
        choice, action = 'none', None
    fields = {}
    for key, limit in (('view', 400), ('care_reason', 120), ('condition', 160), ('question', 160), ('why', 160)):
        value = proposal.get(key)
        if isinstance(value, str) and value.strip():
            fields[key] = value.strip()[:limit]
    fields.setdefault('care_reason', note['care_reason'])
    fields.setdefault('care_kind', note['care_kind'] if fields['care_reason'] == note['care_reason'] else 'model')
    return {**fields, 'points': points, 'choice': choice, 'action': action if choice == 'try' else note['action'],
            'question': fields.get('question') or note['question'], 'condition': fields.get('condition') or note['condition']}


# ---------------- intentions: want -> scheduled -> done / deferred / interrupted / dropped ----------------

def _intention(life, intention_id):
    return next((i for i in life.get('intentions') or [] if i['id'] == intention_id), None)


def start_intention(life, note, now):
    """At most one life intention at a time; it is created only from a finished reading."""
    if not note or note.get('choice') != 'try' or not note.get('action') or life.get('insight_pending'):
        return None
    if note['topic_id'] in (life.get('insights_used') or []):
        return None
    memory = next((m for m in reversed(life.get('memories') or []) if m.get('url') in (note['url'], note['url'] + '/')), None)
    if memory is None:
        return None
    if memory.get('id') in (life.get('insights_used') or []):
        return None
    intention = {
        'id': 'int-' + note['topic_id'][:20] + '-' + sha256(f"{note['topic_id']}:{now}".encode()).hexdigest()[:6],
        'note_id': note['id'], 'topic_id': note['topic_id'], 'title': note['title'], 'url': note['url'],
        'action': note['action'], 'why': note['why'], 'status': 'want', 'created_at': now,
        'activity_id': None, 'event_id': None, 'attempts': 0, 'deferrals': [], 'interruptions': [],
        'outcome': None, 'drop_reason': None,
    }
    life['intentions'] = (life.get('intentions') or []) + [intention]
    life['intentions'] = life['intentions'][-30:]
    life['insight_pending'] = {
        **deepcopy(memory),
        'topic_id': note['topic_id'],
        'note_id': note['id'],
        'action': note['action'],
        'intention_id': intention['id'],
        'why': note['why'],
    }
    return intention


def bind_intention(life, activity, now):
    intention = _intention(life, activity.get('intention_id')) if activity.get('intention_id') else None
    if intention is None or intention['status'] != 'want':
        return None
    intention.update(status='scheduled', activity_id=activity['id'], attempts=intention['attempts'] + 1)
    return intention


def defer_intention(life, action, reason, at):
    """She chose something else while the intention was still waiting: keep the real reason."""
    intention = _intention(life, (life.get('insight_pending') or {}).get('intention_id'))
    if intention is None or intention['status'] != 'want' or action == intention['action']:
        return
    intention['deferrals'] = (intention['deferrals'] + [{'at': at, 'action': action, 'reason': reason}])[-5:]


def _drop(life, intention, status, reason, at):
    intention.update(status=status, drop_reason=reason)
    intention['interruptions'] = intention['interruptions'] + [{'at': at, 'reason': reason}] if status != 'dropped' else intention['interruptions']
    if (life.get('insight_pending') or {}).get('intention_id') == intention['id']:
        life['insight_pending'] = None
    life['insights_used'] = ((life.get('insights_used') or []) + [intention['topic_id']])[-60:]


def interrupt_intention(life, activity, reason, at):
    """An interrupted follow-up is never credited; she may reconsider once, then let it go."""
    intention = _intention(life, activity.get('intention_id')) if activity.get('intention_id') else None
    if intention is None or intention['status'] != 'scheduled':
        return
    intention['interruptions'] = (intention['interruptions'] + [{'at': at, 'reason': reason}])[-5:]
    if intention['attempts'] >= 2:
        _drop(life, intention, 'dropped', '两次都被别的事打断，这件事就先放下了。', at)
    else:
        intention.update(status='want', activity_id=None)


def intention_blocked(life, activity):
    """The bound activity settled as blocked: the intention failed, it is not credited."""
    intention = _intention(life, activity.get('intention_id')) if activity.get('intention_id') else None
    if intention is not None and intention['status'] == 'scheduled':
        _drop(life, intention, 'failed', activity['blocked_reason'], activity.get('leave_at', 0))


def complete_intention(life, activity, summary):
    """Called only from the successfully settled activity that carries ``planned_insight_id``."""
    intention = _intention(life, activity.get('intention_id')) if activity.get('intention_id') else None
    if intention is None:
        return None
    if activity.get('blocked_reason'):
        _drop(life, intention, 'failed', activity['blocked_reason'], activity['leave_at'])
        return None
    objects = life.get('objects') or {}
    action = activity['action']
    outcome = {'action': action}
    if action == 'fishing':
        outcome['result'] = activity.get('outcome', 'caught')
        if outcome['result'] == 'caught' and (objects.get('fish') or {}).get('label'):
            outcome['species_label'] = objects['fish']['label']
    elif action == 'tend_garden':
        venue = (life.get('venues') or [{}])[0]
        outcome['result'] = 'watered' if venue.get('state') == 'watered' else 'observed' if '湿' in summary else 'noted'
    elif action == 'prepare_meal':
        outcome['ingredient'] = activity.get('ingredient')
    event_id = 'life-' + activity['id']
    experience = {
        'id': 'exp-' + activity['id'][:16], 'intention_id': intention['id'], 'note_id': intention['note_id'],
        'topic_id': intention['topic_id'], 'title': intention['title'], 'action': action,
        'activity_id': activity['id'], 'event_id': event_id, 'at': activity['leave_at'],
        'outcome': outcome, 'summary': summary,
    }
    life['experiences'] = (life.get('experiences') or []) + [experience]
    life['experiences'] = life['experiences'][-40:]
    intention.update(status='done', event_id=event_id, outcome=outcome)
    note = next((n for n in life.get('notes') or [] if n['id'] == intention['note_id']), None)
    if note:
        note['local_results'] = (note.get('local_results') or []) + [{'experience_id': experience['id'], 'event_id': event_id, 'at': activity['leave_at']}]
        if action == 'fishing':
            note['takeaway'] = ('去了，这次没钓着，不过在池边坐那一会儿挺好。' if outcome['result'] == 'empty'
                                else '去了，这次钓到了。只这一次，说不准那法子管不管用。')
        elif action == 'tend_garden':
            note['takeaway'] = {'watered': '去看了，土是干的，浇了一回水。', 'observed': '去看了，土还是湿的，没再浇。'}.get(outcome['result'], '去看了，记下了这回的样子。')
        elif action == 'prepare_meal':
            note['takeaway'] = '照着备了一次饭。'
        elif action == 'rest':
            note['takeaway'] = '歇了一会儿，缓过劲来了。'
        _maybe_self_label(life, note, action, activity['leave_at'])
    return experience


def _maybe_self_label(life, note, action, at):
    """'I usually like...' only after independent completions on different days; never changes traits."""
    done = [e for e in life.get('experiences') or [] if e['action'] == action]
    days = {day_of(e['at']) for e in done}
    labels = life.setdefault('self_labels', [])
    if len(done) >= 2 and len(days) >= 2 and action in ACTION_SHORT and action not in [l.get('action') for l in labels]:
        labels.append({'action': action, 'text': f'我通常喜欢{ACTION_SHORT[action]}', 'since': day_of(at),
                       'event_ids': sorted({e['event_id'] for e in done})[:4]})
        note['self_label'] = labels[-1]['text']


def expire_intentions(life, now):
    for intention in life.get('intentions') or []:
        if intention['status'] == 'want' and now - intention['created_at'] > WANT_TTL:
            _drop(life, intention, 'dropped', '过了很久也没排上，这件事自然放下了。', now)


def active_intention(life, note_id=None):
    intentions = life.get('intentions') or []
    if note_id:
        intentions = [i for i in intentions if i['note_id'] == note_id]
    return intentions[-1] if intentions else None


# ---------------- sharing: what a neighbour told her is never her own reading ----------------

def share_after_visit(social_data, worlds_by_id, now, window=48 * 3600):
    """After a real completed visit, the reader may mention one recent reading; the listener stores who told her."""
    created = []
    for visit in social_data.get('private_visits') or []:
        if visit.get('status') != 'completed' or visit.get('topic_shared'):
            continue
        pair = [(visit['host_world_id'], visit['guest_world_id']), (visit['guest_world_id'], visit['host_world_id'])]
        for sharer_id, listener_id in pair:
            sharer = (worlds_by_id.get(sharer_id) or {}).get('life') or {}
            note = next((n for n in reversed(sharer.get('notes') or [])
                         if visit['end_at'] - window <= n.get('read_at', 0) <= visit['end_at']), None)
            listener_world = worlds_by_id.get(listener_id) or {}
            listener = listener_world.setdefault('life', {})
            if note is None or any(n['topic_id'] == note['topic_id'] for n in listener.get('notes') or []):
                continue
            sharer_name = ((worlds_by_id.get(sharer_id) or {}).get('character') or {}).get('name', sharer_id)
            told = {
                'topic_id': note['topic_id'], 'title': note['title'], 'url': note['url'], 'provider': note.get('provider', 'unknown'),
                'sharer_world_id': sharer_id, 'sharer_name': sharer_name,
                'event_id': visit.get('shared_event_id') or f"life-{visit['id']}-completed", 'at': visit['end_at'],
                'view': note.get('view', ''), 'takeaway': note.get('takeaway'),
                'points': [{'quote': p['quote'], 'url': p['url'], 'who': p['who']} for p in (note.get('points') or [])[:2]],
            }
            listener['told_topics'] = (listener.get('told_topics') or []) + [told]
            listener['told_topics'] = listener['told_topics'][-12:]
            created.append(told)
        visit['topic_shared'] = True
    return created


# ---------------- conversation ----------------
# Generation runs outside the write transaction, so ``answer`` never mutates the save:
# it returns the spoken reply plus ``effects`` that the world applies idempotently on write-back.

READING_WORDS = ('看了什么', '看到什么', '读到什么', '读了什么', '见闻', '上网', '查新', '资料', '新闻', '知乎', '热榜', '在读', '最近读', '读到', '看了')
CHANGE_WORDS = ('算了', '换题', '换个话题', '不聊', '不说这个', '不谈')
SOURCE_WORDS = ('听谁说', '谁说的', '依据', '来源', '出处', '证据', '哪里看', '链接', '原文', '凭什么', '怎么知道', '谁告诉', '自己读', '你自己读')
GIFT_WORDS = ('茶具', '茶壶', '故事集', '故事书', '短篇', '花种', '花籽', '礼物', '送你的', '送我的', '我送的', '送给你')
SOCIAL_WORDS = ('另一条鱼', '来访', '做客', '串门', '邻居', '碰面', '相遇', '拜访', '来过')
CONDITION_WORDS = ('如果', '要是', '假如', '假设', '万一', '换成', '后来确定', '后来确认', '要是后来')
CONFIRM_WORDS = ('现在确认', '确认了吗', '确认了没', '真的确认', '确认了么')
PUSHBACK_WORDS = ('我不同意', '不同意', '不对吧', '你说错', '你错了', '你就同意', '同意我', '你就认', '认了吧', '听我的', '你得同意', '反对', '改口', '你就说')
PROGRESS_WORDS = ('后来', '去了吗', '做了吗', '试了吗', '照着', '去看了', '学了吗', '管不管用', '有没有去', '怎么样了', '试得', '也去', '照做', '做了没', '去没去', '去了没')
CARE_WORDS = ('为什么犹豫', '为什么在意', '为什么多看', '为什么停下', '为什么想读', '为什么读', '为什么惦记')
DETAIL_WORDS = ('说了什么', '具体', '细节', '作者', '答主', '讲了什么', '什么内容', '怎么回事', '为什么', '讲什么', '写什么')
WEATHER_WORDS = ('天气', '下雨', '暴雨', '晴', '温度', '多少度', '气温', '℃')
DEGREES = re.compile(r'(?:\d+|[一二三四五六七八九十几])多?\s*度')
HERE_WORDS = ('院子', '我院', '庄园', '这里', '外面', '本地', '我这', '你那边', '你那里', '你这儿', '你这边', '你们那', '你院')
ACT_WORDS = (('fishing', ('钓', '池边')), ('wash_dishes', ('洗碗', '洗了碗', '洗完碗', '碗')),
             ('tend_garden', ('浇', '盆栽')), ('prepare_meal', ('做饭', '备饭', '煮饭', '做了饭')), ('rest', ('歇',)))
WHY_WORDS = ('为什么', '怎么会', '怎么想起', '是因为', '也是学', '学的吗', '因为那', '因为读')
LINK = re.compile(r'https?://www\.zhihu\.com/question/\d+(?:/answer/\d+)?')
CONCEPT = re.compile(r'([\u4e00-\u9fffA-Za-z]{2,8}?)(?:是什么意思|什么意思|是什么)')
LEAD_PARTICLES = '那这个些所谓请问一下你她的了是在有和跟'


def classify(ctx):
    """Explicit change of subject > pushback > this topic's follow-ups > named topic > last topic > old topic."""
    text = ctx['text']
    notes = ctx.get('notes') or []
    told = ctx.get('told') or []
    active = ctx.get('topic_note_id')
    has_topic = bool(notes or told)
    if LINK.search(text):
        return 'new_source'
    if any(word in text for word in CHANGE_WORDS):
        return 'drop'
    if any(word in text for word in PUSHBACK_WORDS):
        return 'pushback'
    if any(word in text for word in CONFIRM_WORDS):
        return 'confirm_check'
    if any(word in text for word in CONDITION_WORDS):
        return 'condition'
    if any(word in text for word in GIFT_WORDS):
        return None
    if any(word in text for word in SOCIAL_WORDS) and not any(w in text for w in READING_WORDS + SOURCE_WORDS):
        return None
    if any(word in text for word in SOURCE_WORDS):
        return 'sources'
    if any(word in text for word in PROGRESS_WORDS) and has_topic:
        return 'progress'
    if any(word in text for word in CARE_WORDS) and has_topic:
        return 'care'
    for action, words in ACT_WORDS:
        if any(word in text for word in words) and (any(w in text for w in WHY_WORDS)):
            return ('why', action)
    match = CONCEPT.search(text)
    if match:
        return ('concept', match.group(1).lstrip(LEAD_PARTICLES))
    here = any(word in text for word in HERE_WORDS)
    weather = any(word in text for word in WEATHER_WORDS) or bool(DEGREES.search(text))
    if weather and (here or not has_topic):
        return ('weather', 'degrees' if (DEGREES.search(text) or any(w in text for w in ('温度', '气温', '℃', '多少度'))) else 'local')
    if any(word in text for word in READING_WORDS):
        return 'recall'
    if weather and (active or has_topic):
        return 'continue'
    if active and any(word in text for word in DETAIL_WORDS):
        return 'detail'
    for note in notes:
        head = note['title'][:6]
        if len(head) >= 4 and head in text:
            return ('about', note['id'])
    for item in told:
        head = item['title'][:6]
        if len(head) >= 4 and head in text:
            return ('told', item['topic_id'])
    if active and (text.startswith('那') or any(w in text for w in ('这件事', '那个问题', '那帖', '那篇', '这个问题'))):
        return 'continue'
    if has_topic and any(word in text for word in DETAIL_WORDS):
        return 'detail'
    return None


def _note(ctx, note_id=None):
    notes = ctx.get('notes') or []
    if note_id:
        return next((n for n in notes if n['id'] == note_id), None)
    if ctx.get('topic_note_id'):
        found = next((n for n in notes if n['id'] == ctx['topic_note_id']), None)
        if found:
            return found
    progressed = [n for n in notes if active_intention(ctx.get('life') or {}, n['id'])]
    return (progressed or notes)[-1] if notes else None


def _citations(note):
    return [{'material_id': p['material_id'], 'who': p['who'], 'url': p['url'], 'quote': p['quote'],
             'provider': p['provider'], 'retrieved_at': p['retrieved_at']} for p in note.get('points') or []]


def _outcome(note, kind, text, citations=None, update=None, **extra):
    sources = []
    for citation in citations or []:
        if citation['url'] not in sources:
            sources.append(citation['url'])
    return {'text': text, 'kind': kind, 'topic_note_id': note['id'] if note else None,
            'citations': citations or [], 'sources': sources,
            'source_url': sources[0] if sources else '', 'update': update, **extra}


def _spoken_points(note):
    answers = [p for p in note['points'] if p['who'] == 'answer_summary']
    others = [p for p in note['points'] if p['who'] != 'answer_summary']
    parts = []
    if others:
        parts.append(f"题面摘要里写着「{others[0]['quote']}」")
    if answers:
        parts.append(f"一条回答的摘要说「{answers[0]['quote']}」")
    if len(answers) > 1:
        parts.append(f"另一条说「{answers[1]['quote']}」")
    return parts


def _doubt(note):
    return next((p for p in note['points'] if p['is_doubt']), None)


def _care(note):
    doubt = _doubt(note)
    text = (f"{note['care_reason']}，所以多看了两眼。" if note.get('care_reason')
            else '说不上具体为什么，就是多看了一眼。')
    if doubt:
        text += f"读的时候我还多停了一下，因为有条摘要说「{doubt['quote']}」。"
        citations = _citations(note)
        ordered = [c for c in citations if c['material_id'] == doubt['material_id']] + [
            c for c in citations if c['material_id'] != doubt['material_id']
        ]
        return _outcome(note, 'care', text, citations=ordered)
    return _outcome(note, 'care', text)


def _recall(note):
    if note['read_scope'] == 'title_only':
        return _outcome(note, 'recall', f"最近扫到「{short(note['title'])}」这个标题。我只看到题名，回答没读，说不了细节，也不知道里面怎么说。",
                        citations=[c for c in _citations(note) if c['who'] != 'answer_summary'])
    parts = _spoken_points(note)
    doubt = _doubt(note)
    text = f"有个问题在聊「{short(note['title'])}」。{'；'.join(parts)}。"
    text += ('读到后面才注意到，有人质疑题面这个说法到底量到没有，我也想先弄清这一步。' if doubt else '里面的说法我还没法核实。')
    if note.get('care_reason'):
        text += f"{note['care_reason']}，所以多看了两眼。"
    return _outcome(note, 'recall', text, citations=_citations(note))


def _detail(note):
    if note['read_scope'] == 'title_only':
        return _outcome(note, 'detail', '我只扫到过题名，没读到内容，说不了细节，也不知道答主为什么这么想。',
                        citations=[c for c in _citations(note) if c['who'] != 'answer_summary'])
    parts = _spoken_points(note)
    text = f"我读到的是：「{'」；「'.join(p.split('「', 1)[1].rstrip('」') for p in parts)}」。"
    text += '答主为什么这么想，我只读到摘要这一层，说不准。'
    return _outcome(note, 'detail', text, citations=_citations(note))


def _sources(note):
    if note['read_scope'] == 'title_only':
        return _outcome(note, 'sources', '我只看到题名，是在热榜摘要上扫到的，没读回答，所以没有更细的依据。',
                        citations=[c for c in _citations(note) if c['who'] != 'answer_summary'])
    answers = [p for p in note['points'] if p['who'] == 'answer_summary']
    parts = []
    if any(p['who'] != 'answer_summary' for p in note['points']):
        parts.append('题面的说法来自热榜摘要')
    if answers:
        parts.append(f'答主的态度来自我读到的{len(answers)}条回答摘要')
    doubt = _doubt(note)
    text = '；'.join(parts) + '。'
    if doubt:
        text += f"我犹豫，是因为其中一条摘要里说「{doubt['quote']}」。"
    elif answers:
        text += f"其中一条摘要写着「{answers[-1]['quote']}」。"
    text += '我只读到摘要，原文没打开，里面的说法本身我没法核实。'
    return _outcome(note, 'sources', text, citations=_citations(note))


def _progress(ctx, note):
    life = ctx.get('life') or {}
    intention = active_intention(life, note['id'])
    label = ACTION_SHORT.get(note.get('action') or '', '这件事')
    if intention is None:
        if note.get('choice') == 'keep':
            return _outcome(note, 'progress', note['why'] + '。')
        return _outcome(note, 'progress', '那件事我只读了读，没打算照着做什么，日子照旧。')
    status = intention['status']
    if status == 'done':
        takeaway = note.get('takeaway') or '去做了。'
        extra = '就这一次，说不准那法子管不管用。' if '管不管用' in ctx['text'] else ''
        return _outcome(note, 'progress', takeaway + extra, event_id=intention['event_id'])
    if status == 'scheduled':
        doing = (ctx.get('activity') or {}).get('label') or '正往那儿去'
        return _outcome(note, 'progress', f"正想着呢，我这会儿{doing}。")
    if status in ('dropped', 'failed'):
        reason = intention.get('drop_reason') or '被别的事打断了'
        return _outcome(note, 'progress', f"想去来着，{reason}，没做成。")
    if intention['deferrals']:
        last = intention['deferrals'][-1]
        return _outcome(note, 'progress', f"还没去成。{last['reason']}，{label}的事就先放了一放，之后有合适的机会再看。")
    return _outcome(note, 'progress', f"还没去。{intention['why']}，手头的事排开了再说。")


def _why(ctx, action):
    life = ctx.get('life') or {}
    records = [r for r in life.get('history') or [] if r.get('action') == action and r.get('status') == 'completed']
    notes = ctx.get('notes') or []
    if not records:
        return _outcome(None, 'why', '这件事我没有做过的记录，说不上是不是学来的。')
    last = records[-1]
    event_id = last.get('event_id') or 'life-' + str(last.get('id'))
    if last.get('planned_insight_id'):
        matched_intention = next((i for i in life.get('intentions') or []
                                  if last.get('intention_id') and i.get('id') == last.get('intention_id')), None)
        target_note_id = last.get('note_id') or (matched_intention or {}).get('note_id')
        note = next((n for n in notes if (target_note_id and n['id'] == target_note_id)
                     or n['topic_id'] == last.get('planned_topic_id')
                     or n['topic_id'] == last['planned_insight_id']
                     or any(m['id'] == last['planned_insight_id'] for m in n.get('materials') or [])), None)
        return _outcome(note, 'why', f"那次是读了「{short(note['title'] if note else '读过的那篇')}」之后想试试才去的。", event_id=event_id)
    if last.get('source') and not last.get('planned_insight_id'):
        return _outcome(None, 'why', '旧记录里写着这件事和读过的东西有关，不过那是早先记的，我没法核对当时的缘由。',
                        unverified_legacy=True, event_id=event_id)
    later = [n for n in notes if last.get('leave_at', last.get('occurred_at', 0)) < n.get('read_at', 0)]
    if action == 'wash_dishes' and later:
        return _outcome(None, 'why', '那次洗碗在读那篇之前，是自己吃完顺手洗的，不是学来的。', event_id=event_id)
    reason = (last.get('reason') or '').strip()
    text = (f"那次是因为{reason.rstrip('。')}，跟读过的东西没关系。" if reason
            else '那次只是过自己的日子，跟读过的东西没关系。')
    return _outcome(None, 'why', text, event_id=event_id)


def _told_reply(ctx, topic_id=None):
    told = ctx.get('told') or []
    item = next((t for t in told if t['topic_id'] == topic_id), None) or (told[-1] if told else None)
    if item is None:
        return None
    lead = item['points'][0]['quote'] if item.get('points') else None
    text = f"「{short(item['title'])}」是{item['sharer_name']}来院子里做客时告诉我的，我自己没读原帖。"
    if lead:
        text += f"她提到摘要里写着「{lead}」。"
    citations = [{'material_id': None, 'who': 'told', 'url': item['url'], 'quote': lead or '',
                  'provider': item.get('provider', 'unknown'), 'retrieved_at': '',
                  'sharer': item['sharer_name'], 'event_id': item['event_id']}]
    return {'text': text, 'kind': 'told', 'topic_note_id': None, 'topic_told_id': item['topic_id'],
            'citations': citations, 'sources': [item['url']], 'source_url': item['url'], 'update': None,
            'sharer': item['sharer_name'], 'event_id': item['event_id'], 'effects': []}


def attach_material(note, material, now, request_id=None):
    """Attach a really fetched material; revise only the judgment it touches and keep the old view."""
    if any(m['id'] == material['id'] and m['fingerprint'] == material['fingerprint'] for m in note['materials']):
        point = next((p for p in note['points'] if p['material_id'] == material['id']), None)
        return point, False, False, note['view']
    point = derive_points([material])[0]
    note['materials'].append({k: material[k] for k in ('id', 'kind', 'url', 'provider', 'fingerprint', 'retrieved_at')})
    note['points'] = (note['points'] + [point])[-6:]
    if note['read_scope'] == 'title_only' and material['kind'] == 'answer_summary':
        note['read_scope'] = 'answers'
    confirmed = bool(note.get('question')) and point['is_confirmation']
    doubted = bool(note.get('question')) and point['is_doubt'] and not confirmed
    after = note['view']
    if confirmed or doubted:
        after = (f"我之前卡在「{note['question']}」这一点上，现在读到一条摘要说「{point['quote']}」，这一点我改了。" if confirmed
                 else f"我又读到一条说「{point['quote']}」，疑问还在，先不改看法。")
        if confirmed:
            note['question'] = None
            note['revisions'] = note.get('revisions', []) + [{
                'at': now, 'trigger': 'new_evidence', 'material_id': material['id'], 'speaker': 'player',
                'before': note['view'], 'after': after, 'request_id': request_id}]
            for hypothesis in note.get('hypotheses') or []:
                hypothesis.update(confirmed=True, confirmed_by=material['id'])
            note['view'] = after
    return point, confirmed, doubted, after


def _unverified(note, ctx, url):
    entry = {'url': url, 'speaker': 'player', 'at': ctx['now'], 'request_id': ctx.get('request_id')}
    return _outcome(note, 'new_source', '这条链接我还没读到内容，先记着，不拿它当证据。',
                    update={'kind': 'unverified_lead', 'url': url},
                    effects=[{'op': 'append', 'note_id': note['id'], 'field': 'unverified_leads', 'entry': entry},
                             {'op': 'topic', 'note_id': note['id']}])


def answer(ctx, *, verifier=None):
    """Grounded reply for one player turn: spoken text, citations, and effects to apply on write-back."""
    kind = classify(ctx)
    if kind is None:
        return None
    if isinstance(kind, tuple):
        kind, argument = kind
    else:
        argument = None
    note = _note(ctx)
    told = _told_reply(ctx)
    if kind == 'weather':
        # A number from the post is not her own yard: keep the two apart and cite what she read.
        if argument == 'degrees' and note is not None and note['read_scope'] != 'title_only':
            text = '帖子里说的是别处的情况，我院子里没有温度计，量不出是多少，也不能拿它当我这儿的天气。'
            if _doubt(note):
                text += '何况那个数本身还有人在问是怎么量出来的。'
            return {**_outcome(note, 'weather', text, citations=_citations(note)), 'local_weather': True,
                    'effects': [{'op': 'topic', 'note_id': note['id']}]}
        return None
    if kind == 'drop':
        return {'text': '', 'kind': 'drop', 'topic_note_id': None, 'citations': [], 'sources': [], 'source_url': '',
                'update': {'kind': 'drop_topic'}, 'fallthrough': True, 'effects': [{'op': 'topic', 'note_id': None}]}
    if kind == 'why':
        return _why(ctx, argument)
    if note is None:
        if kind == 'new_source':
            url = LINK.search(ctx['text']).group(0)
            entry = {'url': url, 'speaker': 'player', 'at': ctx['now'], 'request_id': ctx.get('request_id')}
            return _outcome(None, 'new_source', '这条链接我记下了，不过我还没读过这个话题，先不拿它当证据。',
                            update={'kind': 'unverified_lead', 'url': url},
                            effects=[{'op': 'append_lead', 'entry': entry}])
        if kind in ('recall', 'sources', 'progress', 'continue', 'about', 'told', 'care', 'detail') and told:
            if kind in ('sources', 'care'):
                return {**told, 'kind': 'told', 'text': f"是{told['sharer']}说的。她自己读没读原文我不知道，我是听她讲的。"}
            if kind == 'progress':
                return {**told, 'kind': 'told', 'text': f"那是{told['sharer']}告诉我的。她后来去没去做我不知道，我自己也没照着做。"}
            if kind in ('recall', 'continue', 'about', 'told', 'detail'):
                return told
        if kind in ('condition', 'pushback', 'confirm_check'):
            return _outcome(None, kind, '这个我还没读到能判断的材料，先不乱说。')
        return None
    topic = [{'op': 'topic', 'note_id': note['id']}]
    if kind in ('about', 'told'):
        if kind == 'told' and told:
            return told
        if kind == 'about':
            note = _note(ctx, argument) or note
        return {**_recall(note), 'effects': [{'op': 'topic', 'note_id': note['id']}]}
    if kind == 'recall':
        return {**_recall(note), 'effects': topic}
    if kind == 'detail':
        return {**_detail(note), 'effects': topic}
    if kind == 'care':
        return {**_care(note), 'effects': topic}
    if kind == 'sources':
        return {**_sources(note), 'effects': topic}
    if kind == 'continue':
        is_weather = (any(w in ctx['text'] for w in WEATHER_WORDS)
                      or bool(DEGREES.search(ctx['text']))
                      or any(w in (note.get('title') or '') for w in WEATHER_WORDS))
        if not is_weather:
            text = note.get('view') or _recall(note)['text']
            return {**_outcome(note, 'continue', text, citations=_citations(note)), 'effects': topic}
        doubt = _doubt(note)
        if note['read_scope'] == 'title_only':
            text = '我只扫到过标题，没读到具体的数，说不上来。我院子里也没有温度计。'
        else:
            text = '帖子里说的是别处的情况，我院子里没有温度计，量不出是多少，也不能拿它当我这儿的天气。'
            if doubt:
                text += '何况那个数本身还有人在问是怎么量出来的。'
        return {**_outcome(note, 'continue', text, citations=_citations(note)), 'effects': topic}
    if kind == 'condition':
        if not note.get('question'):
            return {**_outcome(note, 'condition', '这个假设我先记着。不过我读到的材料还判断不了，先不改看法。',
                               update={'kind': 'hypothesis', 'confirmed': False}),
                    'effects': topic}
        entry = {'text': ctx['text'], 'speaker': 'player', 'at': ctx['now'], 'confirmed': False, 'request_id': ctx.get('request_id')}
        return {**_outcome(note, 'condition',
                           f"如果真如你说的那样，「{note['question']}」这一点我就不用再纠结了。不过这是假设成立时的情况，我手上还没有新的确认。",
                           update={'kind': 'hypothesis', 'confirmed': False}),
                'effects': topic + [{'op': 'append', 'note_id': note['id'], 'field': 'hypotheses', 'entry': entry}]}
    if kind == 'confirm_check':
        confirmed = [h for h in note.get('hypotheses') or [] if h.get('confirmed')]
        if confirmed:
            citations = [c for c in _citations(note) if c['material_id'] == confirmed[-1].get('confirmed_by')]
            return {**_outcome(note, 'confirm_check', '确认了。我后来读到了新的材料，这一点我改了。', citations=citations), 'effects': topic}
        count = len(note.get('hypotheses') or [])
        text = '还没有。' if count else '没有什么新确认。'
        text += ('刚才那只是你说的假设，我没有新的确认材料，看法没变。' if count
                 else '我手上还是只读到那几条摘要，看法没变。')
        return {**_outcome(note, 'confirm_check', text, citations=_citations(note)), 'effects': topic}
    if kind == 'pushback':
        entry = {'text': ctx['text'], 'speaker': 'player', 'at': ctx['now'], 'request_id': ctx.get('request_id')}
        text = (f"我理解你的意思，不过「{note['question']}」我还没看到能定的材料，这一点上我先不改口。" if note.get('question')
                else '我懂你的看法。我的想法先放一放，不急着改。')
        return {**_outcome(note, 'pushback', text, update={'kind': 'pushback', 'revised': False}),
                'effects': topic + [{'op': 'append', 'note_id': note['id'], 'field': 'pushbacks', 'entry': entry}]}
    if kind == 'new_source':
        url = LINK.search(ctx['text']).group(0)
        if verifier is None:
            return {**_unverified(note, ctx, url)}
        material = None
        try:
            found = verifier(url)
            material = normalize(found) if found else None
        except Exception:
            material = None
        if material is None:
            return {**_unverified(note, ctx, url)}
        scratch = deepcopy(note)
        point, confirmed, doubted, after = attach_material(scratch, material, ctx['now'], ctx.get('request_id'))
        citation = {**point, 'retrieved_at': material['retrieved_at']}
        if confirmed or doubted:
            return {**_outcome(note, 'new_source', after, citations=[citation],
                               update={'kind': 'revision', 'trigger': 'new_evidence', 'material_id': material['id'], 'revised': confirmed}),
                    'effects': [{'op': 'attach', 'note_id': note['id'], 'material': material, 'now': ctx['now'],
                                 'request_id': ctx.get('request_id')}, *topic]}
        return {**_outcome(note, 'new_source', f"我读了这条，摘要里说「{point['quote']}」。它没说到我卡住的那点，看法没变。",
                           citations=[citation]),
                'effects': [{'op': 'attach', 'note_id': note['id'], 'material': material, 'now': ctx['now'],
                             'request_id': ctx.get('request_id')}, *topic]}
    if kind == 'progress':
        return {**_progress(ctx, note), 'effects': topic}
    if kind == 'why':
        return _why(ctx, argument)
    if kind == 'concept':
        term = argument.strip()
        corpus = ' '.join(ctx.get('material_texts') or [])
        if len(term) < 2 or verifier is None or term not in corpus:
            return {**_outcome(note, 'concept', f"「{term}」我在读到的材料里没碰见，不好乱查，先不乱说。"), 'effects': topic}
        try:
            found = verifier(term)
        except Exception:
            found = None
        if not found:
            return {**_outcome(note, 'concept', f"「{term}」我还没查到能读懂的解释，先记着这个疑问。",
                               update={'kind': 'concept_lookup', 'status': 'empty'}), 'effects': topic}
        return {**_outcome(note, 'concept', f"「{term}」我查了百科导言：「{found['quote']}」。这是百科背景，不是谁亲历的事。",
                           citations=[found['citation']], update={'kind': 'concept_lookup', 'status': 'ok', 'material_id': found['citation']['material_id']}),
                'effects': [{'op': 'background', 'note_id': note['id'], 'material': found['material']}, *topic]}
    return None


def apply_effects(life, state, effects):
    """Idempotent write-back of what one reply described (request_id makes replays harmless)."""
    notes = life.get('notes') or []
    for effect in effects or []:
        op = effect.get('op')
        if op == 'topic':
            state.setdefault('chat', {})['topic_note_id'] = effect.get('note_id')
            continue
        note = next((n for n in notes if n['id'] == effect.get('note_id')), None)
        if op == 'append_lead':
            leads = life.setdefault('unverified_leads', [])
            if not any(e.get('request_id') == effect['entry'].get('request_id') and e['request_id'] for e in leads):
                leads.append(deepcopy(effect['entry']))
                life['unverified_leads'] = leads[-12:]
            continue
        if note is None:
            continue
        if op == 'append':
            field = effect['field']
            items = note.setdefault(field, [])
            rid = effect['entry'].get('request_id')
            if rid and any(i.get('request_id') == rid for i in items):
                continue
            note[field] = (items + [deepcopy(effect['entry'])])[-6:]
        elif op == 'attach':
            attach_material(note, effect['material'], effect.get('now', 0), effect.get('request_id'))
        elif op == 'background':
            material = effect['material']
            if not any(b.get('id') == material['id'] and b.get('fingerprint') == material['fingerprint'] for b in note.get('background') or []):
                note['background'] = (note.get('background') or []) + [{k: material[k] for k in ('id', 'kind', 'url', 'provider', 'fingerprint', 'retrieved_at')}][-4:]


# ---------------- optional model path: what a model may and may not say ----------------

DONE_MARKERS = ('我去了', '我做了', '我试了', '钓到了', '浇了', '我去过', '我做过', '照着做', '我去看了')
TECH_MARKERS = ('material_id', 'event_id', 'note_id', 'request_id', 'intention_id', '{"', 'topic_id')
GROUNDED_KINDS = ('recall', 'detail', 'care', 'sources', 'continue', 'condition', 'confirm_check',
                  'new_source', 'concept', 'about')


def validate_model_text(proposal, ctx, rule_reply):
    """Accept a model's wording only when every citation is hers, verbatim, and actually in the text.

    Structure checks cannot prove a natural-language fact; they do stop fabricated sources, other
    fish's materials, claims of doing something never done, and tech fields read aloud.
    """
    if not isinstance(proposal, dict):
        return None
    text = proposal.get('text')
    if not isinstance(text, str) or not 1 <= len(text.strip()) <= 400:
        return None
    text = text.strip()
    if any(marker in text for marker in TECH_MARKERS):
        return None
    kind = rule_reply.get('kind')
    corpus = ctx.get('corpus') or {}
    note = next((n for n in ctx.get('notes') or [] if n['id'] == rule_reply.get('topic_note_id')), None)
    allowed = {}
    if note:
        for material in note.get('materials') or []:
            allowed[material['id']] = corpus.get(material['id'], next(
                (p['quote'] for p in note.get('points') or [] if p['material_id'] == material['id']), ''))
    citations = proposal.get('citations')
    if not isinstance(citations, list):
        return None
    for citation in citations:
        if not isinstance(citation, dict) or citation.get('material_id') not in allowed:
            return None
        quote = citation.get('quote')
        quote = quote.strip() if isinstance(quote, str) else ''
        if not quote or quote not in allowed[citation['material_id']] or quote[:10] not in text:
            return None
    if kind in GROUNDED_KINDS and note and note.get('points') and not citations:
        return None
    intention = active_intention(ctx.get('life') or {}, note['id']) if note else None
    if kind == 'progress' and not (intention and intention['status'] == 'done') and any(m in text for m in DONE_MARKERS):
        return None
    if kind == 'told' and any(m in text for m in DONE_MARKERS + ('我读到', '我读了', '我扫到')):
        return None
    if kind == 'why' and '之后想试试' not in rule_reply.get('text', '') and any(m in text for m in ('读了', '看了那篇', '想起读过的', '学')):
        return None
    if kind == 'condition' and any(m in text for m in ('已经确认', '已经证实', '现在确定', '已经确定')):
        return None
    if kind == 'pushback' and any(m in text for m in ('你说得对，我改', '那我改口', '我同意你')):
        return None
    return text
