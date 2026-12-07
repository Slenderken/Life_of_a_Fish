"""Player-facing character expression layer.

Separates internal semantic decision reasons (factors, needs, events, scheduling)
from understated, personality-colored Chinese text shown in the player HUD.
All variant selection is deterministic for a given activity/day seed so HUD text
is chosen once when an activity begins and never flickers across polls.
"""
from hashlib import sha256
import re


# Layer 1: Short, natural descriptions of what the character is visibly doing.
ACTIVITY_LABELS = {
    'eat_stir_fry': '吃热菜米饭',
    'eat_stew': '喝热炖菜',
    'eat_rice': '安静扒饭',
    'prepare_meal': '在厨房做饭',
    'wash_dishes': '在水池边洗碗',
    'sleep': '在床上睡觉',
    'rest': '在院里歇着',
    'read_book': '在沙发看书',
    'use_computer': '在书桌用电脑',
    'use_phone': '趴在床上看手机',
    'write_notes': '在餐桌写点东西',
    'stroll': '在池边散步',
    'feed_fish': '去栈桥喂鱼',
    'observe_pond': '在栈桥看鱼',
    'swing': '在树下荡秋千',
    'fishing': '在池边钓鱼',
    'build_rocket': '组装小火箭',
    'launch_rocket': '发射小火箭',
    'collect_rocket': '去信箱取火箭包裹',
    'plant_vegetables': '去菜畦种菜',
    'plant_flowers': '在门廊种花',
    'water_flowers': '给门廊的花浇水',
    'chop_wood': '劈柴搬回屋里',
    'bathe': '在浴室洗澡',
    'toilet': '去趟洗手间',
    'build_garden': '收拾盆栽角',
    'tend_garden': '照看盆栽角',
    'greet_visitor': '在院里招呼朋友',
    'renovate_courtyard': '收拾院子',
    'visit_public_place': '去湖畔茶亭逛逛',
    'resume_carry': '搬运手里的东西',
}

# Short verb phrases used inside first-person inner thoughts & summaries.
SHORT_PHRASES = {
    'eat_stir_fry': '吃饭',
    'eat_stew': '喝炖菜',
    'eat_rice': '吃饭',
    'prepare_meal': '做饭',
    'wash_dishes': '洗碗',
    'sleep': '睡觉',
    'rest': '歇一会儿',
    'read_book': '看会儿书',
    'use_computer': '查点资料',
    'use_phone': '看看手机',
    'write_notes': '写点随笔',
    'stroll': '去池边走走',
    'feed_fish': '去栈桥喂鱼',
    'observe_pond': '去栈桥看看鱼',
    'swing': '去荡会儿秋千',
    'fishing': '去池边钓鱼',
    'build_rocket': '装小火箭',
    'launch_rocket': '发射小火箭',
    'collect_rocket': '取火箭包裹',
    'plant_flowers': '在门廊种花',
    'water_flowers': '给花浇水',
    'plant_vegetables': '去菜畦种菜',
    'chop_wood': '劈点柴',
    'bathe': '洗个澡',
    'toilet': '去趟洗手间',
    'build_garden': '收拾盆栽角',
    'tend_garden': '照看盆栽角',
    'greet_visitor': '招呼朋友',
    'renovate_courtyard': '收拾院子',
    'visit_public_place': '去湖畔茶亭逛逛',
    'resume_carry': '把东西搬到位',
}


def _pick(options, seed_text):
    items = tuple(x for x in options if x)
    if not items:
        return ''
    if len(items) == 1:
        return items[0]
    digest = sha256(str(seed_text).encode('utf-8')).digest()
    idx = int.from_bytes(digest[:4], 'big') % len(items)
    return items[idx]


def archetype_of(char):
    if not isinstance(char, dict):
        return 'default'
    ident = char.get('identity')
    if isinstance(ident, dict):
        innate = ident.get('innate')
        if isinstance(innate, dict) and innate.get('archetype'):
            return innate['archetype']
    pid = char.get('personality')
    if pid in ('default', 'explorer', 'craftsman', 'homebody', 'social'):
        return pid
    return 'default'


def activity_label(action, *, indoors=False, phase_label='', reading_story_book=False):
    if reading_story_book:
        return '翻看故事集'
    if phase_label:
        return phase_label
    if action == 'rest' and indoors:
        return '在屋里歇着'
    return ACTIVITY_LABELS.get(action, action or '在院里歇着')


# Layer 2: Long-term aspirations expressed as personal wishes (never system objectives).
LEGACY_GOAL_TITLE_MAP = {
    '组装并发射火箭': '想亲手造一枚小火箭',
    '在院子里布置盆栽角': '想在院里留一角盆栽',
    '亲手把庄园小火箭组装完成并送上天空': '想亲手造一枚小火箭送上天',
    '把庄园日常与外界见闻记成一本生活手记': '想攒一本庄园生活手记',
    '摸清池塘鱼群与四季水边的习性': '想摸清池塘鱼群的小习性',
    '持续搜集外界见闻并整理成探索札记': '想攒一本外面的见闻札记',
    '在院子里养出一处生机勃勃的植物观察角': '想在院里养一处植物角落',
    '把庄园小火箭从零件到点火完整造出来': '想亲手把小火箭造出来送上天',
    '分步把庭院和盆栽角打理成顺手的工作家园': '想把院子和盆栽角收拾顺手',
    '整理一本扎实的手作与庄园修缮笔记': '想写一本自己的手作笔记',
    '把每天的一日三餐和午后茶歇都过得有滋味': '想把每天的三餐茶歇过暖和',
    '在屋里慢慢读完书架上感兴趣的闲书': '想慢慢读完书架上的闲书',
    '在院子里晒晒太阳，随心照料几盆好养活的花草': '想在院里养几盆晒太阳的花草',
    '常去湖畔茶亭结识邻居，成为大家的暖心熟人': '想常去茶亭和邻居混个熟脸',
    '搜集有趣的话题与随笔，下次串门讲给朋友听': '想攒点好玩的事讲给朋友听',
    '把小院收拾得热闹好客，随时欢迎朋友来做客': '想把院子收拾得随时能待客',
}


def rocket_goal_title(world_status='building'):
    if world_status == 'displayed':
        return '小火箭已经摆上书架了'
    if world_status in ('mailbox', 'collected'):
        return '去信箱取小火箭纪念包裹'
    if world_status == 'launched':
        return '等小火箭的纪念包裹寄到'
    if world_status == 'ready':
        return '想亲眼看小火箭升空'
    return '想亲手造一枚小火箭'


def garden_goal_title(completed=False):
    return '院里的盆栽角收拾好了' if completed else '想在院里留一角盆栽'


def present_goal_title(goal):
    if not isinstance(goal, dict):
        return ''
    gid = goal.get('id')
    if gid == 'rocket':
        return rocket_goal_title(goal.get('world_status') or ('displayed' if goal.get('status') == 'completed' else 'building'))
    if gid == 'garden':
        return garden_goal_title(goal.get('status') == 'completed')
    raw = str(goal.get('title') or '').strip()
    return LEGACY_GOAL_TITLE_MAP.get(raw, raw)


# Layer 3: Natural first-person inner thoughts.

_URGENT_HUNGER = {
    'eat_stir_fry': {
        'default': ('肚子好饿，先去吃口热饭。', '真饿了，坐下来把饭吃了。', '饿得不行了，先顾着吃饭。'),
        'explorer': ('饿得没劲出门了，先去把饭吃了。', '肚子咕咕叫了，先吃口热饭再说。'),
        'craftsman': ('饿了，先吃饭，吃饱才好干活。', '肚子空了，先坐下来把饭吃了。'),
        'homebody': ('肚子好饿，赶紧坐下来吃口热乎饭。', '饿了，先好好把这顿饭吃了。'),
        'social': ('肚子叫得厉害，先填饱肚子再说。', '好饿啊，先去吃顿热饭。'),
    },
    'prepare_meal': {
        'default': ('肚子好饿，得找点吃的了。', '饿透了，先去厨房煮点东西。', '实在饿了，快去做点热饭吃。'),
        'explorer': ('肚子好饿，先回厨房弄点吃的。', '真饿了，得赶紧做口热饭垫垫。'),
        'craftsman': ('饿得发慌，先去厨房做顿实在饭。', '先停一下，去厨房把饭做了。'),
        'homebody': ('肚子好饿，去厨房给自己做点热乎的。', '真饿了，煮顿热饭好好吃一顿。'),
        'social': ('肚子好饿，先去厨房弄点吃的吧。', '快饿扁了，赶紧去做口饭吃。'),
    },
    'fishing': {
        'default': ('肚子好饿，家里没存菜了，去池边碰碰运气。', '真饿了，去池塘看看能不能钓条鱼回来。'),
        'explorer': ('家里没食材了，去池边甩一竿找点吃的。', '肚子好饿，正好去池塘试试今天有没有鱼。'),
        'craftsman': ('家里断粮了，先去池边钓条鱼回来。', '灶边没菜了，去池塘钓一条备着。'),
        'homebody': ('家里没吃的了，只好去池边钓条鱼回来做饭。', '肚子好饿，去池塘碰碰运气吧。'),
        'social': ('家里没食材了，去池边钓条鱼回来吃。', '肚子好饿，去池塘边碰碰运气。'),
    },
}

_URGENT_SLEEP = {
    'night': {
        'default': ('夜深了，该上床睡觉了。', '不早了，钻被窝好好睡一觉。', '天色深了，早点休息吧。'),
        'explorer': ('玩了一天也晚了，先睡一觉，明天再看。', '夜深了，盖好被子睡吧。'),
        'craftsman': ('天黑透了，收工睡觉，明天早起接着弄。', '到点睡了，养足精神明天再忙。'),
        'homebody': ('夜深了，钻进暖和被窝里睡个好觉。', '困意上来了，舒舒服服睡一觉吧。'),
        'social': ('这么晚了，先睡一觉，明天再出门转转。', '夜深了，该躺下睡觉了。'),
    },
    'tired': {
        'default': ('实在太困了，先躺到床上睡一觉。', '累得睁不开眼，去睡一会儿吧。'),
        'explorer': ('跑累了，眼睛都有点酸，先去睡一觉。', '实在困了，回床上缓一缓。'),
        'craftsman': ('今天耗了不少力气，先睡一觉回回神。', '累透了，躺下歇歇再说。'),
        'homebody': ('好困啊，钻回床上好好睡一觉。', '浑身犯懒，上床睡一会儿吧。'),
        'social': ('实在撑不住困意了，先去睡一觉。', '太累了，先躺下补个觉。'),
    },
    'pre_bed': {
        'default': ('夜深了，也有点犯困，早点上床吧。', '天不早了，早点躺下休息。'),
        'explorer': ('眼皮有点沉了，今天先到这儿，早点睡。', '夜深了，困意上来了，早点睡吧。'),
        'craftsman': ('差不多到点了，早点睡，明天精神些。', '有点困了，今天先收尾上床。'),
        'homebody': ('夜深了，有点犯困，早早钻被窝最舒服。', '天晚了，先躺下听会儿安静的夜。'),
        'social': ('有点困了，早点睡，明天才有精神。', '夜深了，先去睡吧。'),
    },
    'rest_fallback': {
        'default': ('实在累了，先就地缓口气。', '好累，先歇一会儿再动。'),
        'homebody': ('好乏啊，先坐着歇一会儿吧。', '走不动了，先喘口气。'),
    },
}


def urgent_thought(kind, action, *, char=None, seed=''):
    arch = archetype_of(char)
    key = f'urgent:{kind}:{action}:{arch}:{seed}'
    if kind == 'hunger':
        by_action = _URGENT_HUNGER.get(action) or _URGENT_HUNGER['prepare_meal']
        pool = by_action.get(arch) or by_action['default']
        return _pick(pool, key), '饥饿达到临界值，优先进食或筹备食物。'
    if kind == 'sleep_night':
        pool = _URGENT_SLEEP['night'].get(arch) or _URGENT_SLEEP['night']['default']
        return _pick(pool, key), '进入夜间睡眠时段。'
    if kind == 'sleep_tired':
        pool = _URGENT_SLEEP['tired'].get(arch) or _URGENT_SLEEP['tired']['default']
        return _pick(pool, key), '疲劳达到临界值，优先睡觉恢复。'
    if kind == 'sleep_pre_bed':
        pool = _URGENT_SLEEP['pre_bed'].get(arch) or _URGENT_SLEEP['pre_bed']['default']
        return _pick(pool, key), '接近睡点且已有明显困意。'
    pool = _URGENT_SLEEP['rest_fallback'].get(arch) or _URGENT_SLEEP['rest_fallback']['default']
    return _pick(pool, key), '极度疲惫且床铺不可用，就近休息。'


# Activity-centered natural thoughts, grouped by action and personality archetype.
_ACTION_THOUGHTS = {
    'read_book': {
        'default': (
            '想挑本合眼缘的书，在沙发上静静翻一会儿。',
            '手头正好空下来，去拿本书看看。',
            '想找本书读几页，顺便缓一缓心神。',
        ),
        'explorer': (
            '今天想找本有趣的书看看。',
            '去书架翻翻，看能不能碰上没留意过的东西。',
            '突然想从书里找点新鲜念头。',
        ),
        'craftsman': (
            '难得清闲一阵，坐下来翻几页书。',
            '趁手头顺当，去沙发看会儿书静静心。',
            '想查查书里有没有用得上的门道。',
        ),
        'homebody': (
            '窝到沙发里翻几页闲书挺舒服的。',
            '不赶什么，拿本书慢慢看一会儿。',
            '屋里挺安稳，正好靠在沙发上看会儿书。',
        ),
        'social': (
            '翻几页有意思的书，说不定下次能拿来聊。',
            '去沙发看会儿书，看看里头有什么好玩的故事。',
            '安静翻会儿书，攒点新鲜话头。',
        ),
    },
    'use_computer': {
        'default': (
            '去书桌前用电脑查点外面的事。',
            '心里惦记着点东西，去电脑前翻翻看。',
            '坐到书桌前看看外面最近有什么新鲜事。',
        ),
        'explorer': (
            '突然想起件想弄明白的事，去电脑前查查看。',
            '想上网翻点外面的新鲜资料。',
            '去电脑前转一圈，看看外面又出了什么有意思的动静。',
        ),
        'craftsman': (
            '去电脑前查点实用的资料，留着以后用。',
            '坐到书桌前核对点东西，顺便看看外界消息。',
            '去翻翻资料，看有没有能借鉴的做法。',
        ),
        'homebody': (
            '坐到书桌前慢慢浏览会儿，看看外面的世界。',
            '不想出门折腾，在电脑前逛逛挺好的。',
            '去书桌前坐会儿，随便翻点感兴趣的。',
        ),
        'social': (
            '去电脑前看看外面都在聊什么热闹事。',
            '刷点新鲜话题，下次去茶亭好跟邻居聊。',
            '坐到书桌前看看外面的新消息。',
        ),
    },
    'use_phone': {
        'default': (
            '趴到床上刷一会儿手机放松下。',
            '躺下来翻翻手机，随便看看。',
        ),
        'explorer': (
            '趴床上翻翻手机，看有没有什么稀奇事。',
            '随手刷刷手机，找点新鲜话题。',
        ),
        'craftsman': (
            '躺下来看两眼手机，歇会儿手脚。',
            '稍微松口气，翻两下手机就起来。',
        ),
        'homebody': (
            '往床上一趴，安安静静看会儿手机。',
            '窝在床上刷会儿手机，什么也不急。',
        ),
        'social': (
            '躺下来看看手机，顺便留意下有没有新消息。',
            '翻翻手机里的热闹事，待会儿说不定能分享给朋友。',
        ),
    },
    'write_notes': {
        'default': (
            '坐到餐桌边写几行字，把最近的想法留下来。',
            '趁着记得清楚，去写点随笔。',
            '想拿笔写写这阵子的日常。',
        ),
        'explorer': (
            '把刚才留意到的细节记下来，免得过会儿忘了。',
            '去餐桌边理理新发现，写几行笔记。',
        ),
        'craftsman': (
            '坐下来把这阵子动手的门道记清楚。',
            '去写几行笔记，把步骤和想法归拢一下。',
        ),
        'homebody': (
            '坐在桌边慢悠悠写几行随笔挺踏实的。',
            '趁着安静，记点今天的小念头。',
        ),
        'social': (
            '把好玩的事写下来，下次串门讲给朋友听。',
            '去桌边记几笔，留着以后跟人聊。',
        ),
    },
    'fishing': {
        'default': (
            '去池边甩一竿，看看今天手气怎么样。',
            '想去木栈桥坐一会儿，顺便钓条鱼。',
            '去池塘边静静钓会儿鱼。',
        ),
        'explorer': (
            '去池边抛一竿，顺便看看今天水里的动静。',
            '今天水边看着挺有意思，去钓会儿鱼试试。',
            '想去栈桥探探今天的鱼情。',
        ),
        'craftsman': (
            '去池边钓条鱼回来，家里鱼池还能添一条。',
            '趁着有空，去栈桥钓一会儿鱼备着。',
        ),
        'homebody': (
            '去池边慢慢坐着钓鱼，不急着非要钓上来。',
            '去水边吹吹风，顺便甩一竿试试。',
        ),
        'social': (
            '去池边坐着钓会儿鱼，说不定还能碰上路过的动静。',
            '去栈桥甩两竿，换换心情。',
        ),
    },
    'observe_pond': {
        'default': (
            '去栈桥站一会儿，看看池塘里的鱼。',
            '想去水边看看鱼群今天游得怎么样。',
        ),
        'explorer': (
            '去栈桥瞧瞧池塘里的鱼今天都在干嘛。',
            '想近点看看水面和鱼群的新动静。',
        ),
        'craftsman': (
            '去栈桥巡一眼鱼塘，看看水色和鱼群状态。',
            '顺路看看池塘里的鱼长势如何。',
        ),
        'homebody': (
            '站到栈桥上发会儿呆，看看水里的鱼游来游去。',
            '去水边静静看会儿鱼，挺解乏的。',
        ),
        'social': (
            '去栈桥看看这群小鱼，跟它们打个照面。',
            '去水边转转，看看鱼塘今天热不热闹。',
        ),
    },
    'feed_fish': {
        'default': (
            '去木栈桥撒把饲料，池塘里的鱼该饿了。',
            '今天还没喂鱼呢，去栈桥撒点食。',
        ),
        'explorer': (
            '去栈桥撒把饲料，顺便看看鱼群抢食的样子。',
            '给鱼塘撒些饲料，瞧瞧哪几条游得最快。',
        ),
        'craftsman': (
            '该给池塘投喂了，去栈桥把饲料撒匀。',
            '趁着顺路，先去栈桥把鱼喂饱。',
        ),
        'homebody': (
            '去栈桥给小鱼们撒点吃的，看它们吃饱我也安心。',
            '今天还没顾上喂鱼，去撒一把饲料吧。',
        ),
        'social': (
            '去栈桥给鱼群开饭，它们肯定等着呢。',
            '去撒把饲料，看看小鱼们聚过来的热闹劲儿。',
        ),
    },
    'stroll': {
        'default': (
            '去池边慢慢走一圈，透透气。',
            '在屋里坐久了，去水边散散步。',
        ),
        'explorer': (
            '出门沿着池边走走，看看院子角落有没有新变化。',
            '去水边转一圈，顺便四处瞧瞧。',
        ),
        'craftsman': (
            '顺着小路去池边走一趟，松快松快筋骨。',
            '出去绕院子走一圈，透口气再干别的。',
        ),
        'homebody': (
            '慢悠悠去池边逛一圈，吹吹风就回来。',
            '走两步活动一下，去水边看看光影。',
        ),
        'social': (
            '出门沿着池边逛逛，看看外面有没有什么动静。',
            '去水边散步透透气，顺便张望一下四周。',
        ),
    },
    'swing': {
        'default': (
            '去树下荡一会儿秋千，吹吹风。',
            '想坐到秋千上慢慢晃一会儿。',
        ),
        'explorer': (
            '去树下荡会儿秋千，换个高度看看院子。',
            '坐会儿秋千吹吹风，歇歇脑子。',
        ),
        'craftsman': (
            '去树下荡两下秋千，让手脚彻底松一会儿。',
            '难得闲着，去秋千上坐几分钟。',
        ),
        'homebody': (
            '去树下慢慢荡会儿秋千，什么都不想。',
            '今天不急着忙，去秋千上晒晒风挺好的。',
        ),
        'social': (
            '去院子里荡会儿秋千，换个轻快心情。',
            '坐会儿秋千晃一晃，看着院子发会儿呆。',
        ),
    },
    'build_rocket': {
        'default': (
            '今天再装一点小火箭吧。',
            '去工作台拿零件，接着把小火箭往前推进一段。',
            '趁着有精神，再敲一段小火箭。',
        ),
        'explorer': (
            '去看看小火箭这一段怎么装，试着把它拼起来。',
            '今天再装一段小火箭，真想早点看它成形。',
        ),
        'craftsman': (
            '趁着顺手，把火箭这一段装扎实。',
            '去拿零件开工，今天再稳稳装完一段。',
            '今天再做一点吧，一步步来最稳妥。',
        ),
        'homebody': (
            '趁着现在精神不错，慢慢装一段小火箭吧。',
            '去院里敲一会儿火箭零件，不急，做多少算多少。',
        ),
        'social': (
            '再装一段小火箭，等造好了就能跟朋友们炫耀一下。',
            '去忙会儿小火箭，今天再推进一点。',
        ),
    },
    'launch_rocket': {
        'default': (
            '小火箭终于装好了，去院子里看它升空吧。',
            '等这一刻好久了，去点火送小火箭上天。',
        ),
        'craftsman': (
            '四段都装妥了，去点火试试它的成色。',
            '终于到点火的时候了，去院里看它稳稳飞上去。',
        ),
        'explorer': (
            '小火箭准备好了，真想亲眼看它冲上天。',
            '去院里点火，看看这枚小火箭能飞多高。',
        ),
    },
    'collect_rocket': {
        'default': (
            '门口邮箱到了小火箭的纪念包裹，去取回屋里摆好。',
            '小火箭的纪念手办寄到了，去信箱拿回来放上书架。',
        ),
    },
    'prepare_meal': {
        'default': (
            '有点饿了，去厨房做顿饭吃。',
            '去灶边热锅做份饭，一会儿好吃。',
        ),
        'explorer': (
            '先去厨房弄点吃的，填饱肚子再琢磨别的。',
            '有点饿了，回厨房做份简简单单的热饭。',
        ),
        'craftsman': (
            '先去厨房把饭备好，忙起来也不至于饿着。',
            '有点饿了，去灶前利落做份饭。',
        ),
        'homebody': (
            '有点饿了，想认真做顿热乎饭慢慢吃。',
            '去厨房炖点热乎的，屋里闻着饭香最踏实。',
        ),
        'social': (
            '有点饿了，去厨房做顿香喷喷的饭。',
            '先下厨弄点热菜，吃饱了才有精神。',
        ),
    },
    'eat_stir_fry': {
        'default': (
            '饭还热着，先坐下来吃饭吧。',
            '有点饿了，去餐桌把饭吃了。',
        ),
        'homebody': (
            '热饭正好端上桌了，坐下来慢慢吃。',
            '趁着饭菜热乎，安安心心吃一顿。',
        ),
        'craftsman': (
            '饭备好了，先吃饱再接着忙。',
            '坐下来把这顿饭吃完。',
        ),
    },
    'wash_dishes': {
        'default': (
            '刚用过的碗还放着，顺手洗干净吧。',
            '趁手把碗刷了收起来，桌上清爽些。',
        ),
        'craftsman': (
            '饭后碗筷还是趁早刷干净归位才利落。',
            '把水池边的碗洗了收好。',
        ),
        'homebody': (
            '慢慢把碗洗干净收进碗柜，厨房暖融融的也整齐。',
            '顺手把刚用过的碗刷了。',
        ),
    },
    'plant_vegetables': {
        'default': (
            '菜畦空着呢，去翻翻土撒点菜种。',
            '家里存粮不多了，去菜园种一小畦菜。',
        ),
        'craftsman': (
            '趁着土还松，去把菜畦种上，省得后面缺菜。',
            '去菜园翻土播种，提前把口粮备稳当。',
        ),
        'homebody': (
            '去菜畦种点青菜，过阵子就能吃上自家种的了。',
            '趁着不急，去菜园慢悠悠撒点种子。',
        ),
    },
    'plant_flowers': {
        'default': (
            '门廊边有空花盆，种一株花看着心情好。',
            '去门廊种点花，给门口添点颜色。',
        ),
        'homebody': (
            '门口的花盆空着怪可惜的，去种一盆花吧。',
            '给门廊添一盆新花，推门就能瞧见。',
        ),
        'explorer': (
            '去门廊种一株花，看看它过几天怎么发芽。',
            '想在门口栽一盆花，顺便观察它慢慢长大。',
        ),
    },
    'water_flowers': {
        'default': (
            '门廊花盆里的土有点干了，去浇点水。',
            '去给门口的花浇浇水，别让它们渴着。',
        ),
        'homebody': (
            '拎点水去照看门口的花，土干了得润一润。',
            '去给门廊的小花浇点水。',
        ),
    },
    'chop_wood': {
        'default': (
            '壁炉边还能再添些柴，去院里劈几捆搬回来。',
            '趁着有劲，去劈点柴放回屋里备着。',
        ),
        'craftsman': (
            '趁着顺手去劈些柴，码到壁炉边才踏实。',
            '柴火还能再备点，去劈一捆搬回屋。',
        ),
        'homebody': (
            '屋里柴火快见底了，去劈一点搬回来烤火用。',
            '去劈点柴备着，晚上屋里才暖和。',
        ),
    },
    'bathe': {
        'default': (
            '去洗个热水澡，解解乏。',
            '忙活了一阵，去洗个澡清爽一下。',
        ),
        'homebody': (
            '泡个热乎乎的澡，浑身都会松快不少。',
            '去洗个热水澡，洗完窝着最舒服。',
        ),
        'craftsman': (
            '干完一阵活，去洗个澡冲冲乏气。',
            '去浴室洗个澡，清爽利落些。',
        ),
    },
    'toilet': {
        'default': (
            '先去一趟洗手间。',
            '去趟洗手间再说。',
        ),
    },
    'rest': {
        'default': (
            '稍微有点累了，先歇一会儿吧。',
            '停下来发会儿呆，缓一缓神。',
            '不急着做什么，先坐着歇会儿。',
        ),
        'explorer': (
            '走了不少路，先歇一会儿攒点劲。',
            '停下来喘口气，想想待会儿去哪儿转。',
        ),
        'craftsman': (
            '歇这一会儿，一会儿还得接着干。',
            '先停手缓口气，不急这一时。',
        ),
        'homebody': (
            '什么也不想赶，先舒舒服服歇一会儿。',
            '晒着光发会儿呆，挺好的。',
        ),
        'social': (
            '先坐下来歇口气，顺便放空一下。',
            '稍微缓一会儿，待会儿再找点乐子。',
        ),
    },
    'build_garden': {
        'default': (
            '想把院子空着的那一角收拾成盆栽角。',
            '去院里弄弄盆栽角，一点点把它搭起来。',
        ),
        'craftsman': (
            '把院里那块空角规整出来，好好搭个盆栽角。',
            '接着收拾盆栽角，弄顺手了看着舒坦。',
        ),
        'explorer': (
            '把院角收拾出来养植物，以后就能天天近距离观察了。',
            '去折腾一下盆栽角，留块养花草的地方。',
        ),
    },
    'tend_garden': {
        'default': (
            '去看看盆栽角里的花草，顺手照料一下。',
            '好一会儿没去盆栽角了，去瞧瞧长势。',
        ),
        'explorer': (
            '去盆栽角看看有没有新抽芽或新变化。',
            '想近点瞧瞧盆栽角的植物今天怎么样。',
        ),
        'homebody': (
            '去院角照看照看花草，慢慢打理一会儿。',
            '去盆栽角转一圈，给花草理理叶。',
        ),
    },
    'renovate_courtyard': {
        'default': (
            '趁着有想法，把院子再收拾布置一下。',
            '去院里摆弄一下物件，让院子更顺眼些。',
        ),
        'craftsman': (
            '把院子按心里想的样子一点点拾掇顺手。',
            '去院里接着布置，把这处收拾利落。',
        ),
        'social': (
            '把院子拾掇得更热闹舒坦，回头朋友来了也好坐。',
            '去布置一下院子，弄得更有待客的样子。',
        ),
    },
    'visit_public_place': {
        'default': (
            '一个人待久了，想去湖畔茶亭广场走走。',
            '出门去湖畔茶亭转一圈，看看热闹。',
        ),
        'explorer': (
            '去湖畔茶亭逛逛，看今天外面有什么新鲜事。',
            '出门走远一点，去茶亭广场看看动静。',
        ),
        'social': (
            '一个人待久了有点闷，去湖畔茶亭碰碰熟人。',
            '想去茶亭广场找邻居聊几句近况。',
            '出门去茶亭逛逛，看看今天谁也在。',
        ),
        'homebody': (
            '难得想出门走走，去湖畔茶亭坐一会儿就回来。',
            '去茶亭吹吹湖风，换个地方发会儿呆。',
        ),
    },
    'greet_visitor': {
        'default': (
            '有朋友来院里做客了，过去招呼一下。',
            '去院子里迎迎朋友，聊几句。',
        ),
        'social': (
            '朋友来了，快过去泡茶聊聊天。',
            '难得有客人来串门，赶紧去招呼。',
        ),
        'craftsman': (
            '朋友过来了，先把手头放一放去招待一下。',
            '去院里见见朋友，别让人久等。',
        ),
        'homebody': (
            '有熟人来串门了，去院里坐着慢慢聊会儿。',
            '过去招呼一下朋友，顺便一起喝口茶。',
        ),
    },
    'sleep': {
        'default': (
            '困了，上床睡一觉吧。',
            '先躺下好好睡一会儿。',
        ),
    },
}


def choice_thought(
    action,
    *,
    factor='',
    char=None,
    weather='clear',
    clock=12.0,
    needs=None,
    rocket=None,
    visitor=None,
    gift_spec=None,
    gift_use=False,
    commitment=None,
    paused=False,
    pending=None,
    need_beats_event=False,
    seed='',
):
    """Build (player_facing_thought, internal_semantic_reason) for an autonomous choice."""
    arch = archetype_of(char)
    phrase = SHORT_PHRASES.get(action, ACTIVITY_LABELS.get(action, action))
    needs = needs or {}
    key = f'choice:{action}:{factor}:{arch}:{seed}'

    # 1. Visitor arrival
    if action == 'greet_visitor' and visitor:
        guest = visitor.get('name') or '朋友'
        prompt = bool(visitor.get('prompt', True))
        if prompt:
            pool = {
                'social': (f'{guest}来了，快去院里招呼聊聊。', f'{guest}来串门了，正好一起说说话。'),
                'craftsman': (f'{guest}过来了，先把手头放一放去见见。', f'{guest}来了，先过去招呼一声。'),
                'homebody': (f'{guest}来了，去院里一起坐会儿吧。', f'{guest}来串门了，去迎一下。'),
            }.get(arch, (f'{guest}来了，先过去打声招呼。', f'{guest}来串门了，去院里迎一下。'))
            return _pick(pool, key), f'接受并立即接待来访朋友 {guest}。'
        pool = (
            f'刚答应见{guest}，手头正好告一段落，这就过去。',
            f'让{guest}稍等了一会儿，赶紧去院里招呼。',
        )
        return _pick(pool, key), f'手头事项告一段落后，前往接待来访朋友 {guest}。'

    # 2. Pending gift
    if gift_spec:
        text = gift_spec['use_reason'] if gift_use else gift_spec['unbox_reason']
        return text, f"处理待拆/待用礼物：{gift_spec.get('label', '')}。"

    # 3. Commitment (from postcard / player chat suggestion)
    if commitment:
        return commitment['reason'], f"兑现已答应的约定：{action}。"

    # 4. Resume paused rocket segment
    if action == 'build_rocket' and paused:
        pool = (
            '把上次停下来的那段小火箭接上装完。',
            '手头那段火箭还没收尾，接着弄完吧。',
        )
        return _pick(pool, key), '恢复此前中断的可续做火箭组装阶段。'

    # 5. Reading insight follow-up (unless urgent physiological need overrode it)
    if pending and pending.get('action') == action:
        if action == 'prepare_meal' and needs.get('hunger', 0) >= 0.45 and (need_beats_event or factor == 'need'):
            return _pick(_ACTION_THOUGHTS['prepare_meal'].get(arch, _ACTION_THOUGHTS['prepare_meal']['default']), key), '饥饿需求优先于阅读意向。'
        if action == 'rest' and needs.get('fatigue', 0) >= 0.70 and (need_beats_event or factor == 'need'):
            return _pick(_ACTION_THOUGHTS['rest'].get(arch, _ACTION_THOUGHTS['rest']['default']), key), '疲劳需求优先于阅读意向。'
        title = pending.get('title') or ''
        if title:
            pool = (
                f'想起读过的「{title}」，想找机会亲手试试看。',
                f'还惦记着「{title}」里提到的事，去试一下吧。',
            )
            return _pick(pool, key), f'由阅读见闻「{title}」触发的日常尝试意向。'

    # 6. Rocket-stage grounded nuance when building rocket
    if action == 'build_rocket' and isinstance(rocket, dict):
        stage = int(rocket.get('stage', 0))
        if stage == 0 and factor in ('goal', 'plan', 'personality'):
            pool = (
                '想亲手造一枚小火箭，今天就从底座开始吧。',
                '准备开工造小火箭，先把第一段底座装起来。',
            )
            return _pick(pool, key), f'因子={factor}，开始组装火箭第1段。'
        if stage == 3 and factor in ('goal', 'plan', 'personality'):
            pool = (
                '小火箭只差最后一段锥顶了，今天把它装完吧。',
                '眼看就要完工了，去把最后一段火箭拼上去。',
            )
            return _pick(pool, key), f'因子={factor}，完成火箭最后一段。'

    # 7. Grounded weather context (only when weather actually matches!)
    if weather in ('rain', 'storm') and action in ('read_book', 'write_notes', 'use_computer', 'rest', 'prepare_meal'):
        rain_pools = {
            'read_book': ('外面在下雨，正好窝在沙发里看会儿书。', '听着雨声翻几页书，挺安稳的。'),
            'write_notes': ('下雨天出不去，坐桌边写几行字吧。', '外面下着雨，正好静下心来记点东西。'),
            'use_computer': ('外头在下雨，坐书桌前用电脑翻点东西看。', '雨天留在屋里，去电脑前查点感兴趣的。'),
            'rest': ('外面下着雨，在屋里听雨歇一会儿吧。', '雨天不急着干嘛，先窝着缓会儿神。'),
            'prepare_meal': ('雨天最适合在屋里煮点热乎饭吃。', '外面凉丝丝的还下着雨，去做顿热饭吧。'),
        }
        if factor in ('weather', 'plan', 'personality', 'need'):
            return _pick(rain_pools[action], key), f'雨天室内偏好（因子={factor}，天气={weather}）。'

    if factor == 'weather' and weather == 'clear' and 7.0 <= clock < 18.5:
        clear_pools = {
            'stroll': ('外面天气真好，去池边走一圈晒晒光。', '天晴着呢，出去沿着水边散散步。'),
            'fishing': ('难得天晴风轻，去池边甩一竿试试。', '外面天气不错，去栈桥钓会儿鱼。'),
            'observe_pond': ('天晴水也亮堂，去栈桥看看池塘里的鱼。', '外面阳光正好，去水边看看鱼群。'),
            'swing': ('外面晴朗得很，去树下荡会儿秋千吹吹风。', '好天气不该闷在屋里，去荡会儿秋千。'),
            'visit_public_place': ('外面天这么好，去湖畔茶亭逛逛吧。', '晴天出门走走，顺便去茶亭看看谁在。'),
        }
        if action in clear_pools:
            return _pick(clear_pools[action], key), f'晴好天气吸引室外活动（天气={weather}）。'
        return f'外面天气不错，顺便{phrase}。', f'天气因素驱动（天气={weather}）。'

    # 8. Specific event-triggered everyday chores (always crisp and visible)
    if factor == 'event':
        if action == 'wash_dishes':
            return _pick(_ACTION_THOUGHTS['wash_dishes'].get(arch, _ACTION_THOUGHTS['wash_dishes']['default']), key), '事件：餐后待洗碗。'
        if action == 'collect_rocket':
            return _pick(_ACTION_THOUGHTS['collect_rocket']['default'], key), '事件：火箭纪念包裹已投递。'
        if action == 'plant_vegetables':
            return _pick(_ACTION_THOUGHTS['plant_vegetables'].get(arch, _ACTION_THOUGHTS['plant_vegetables']['default']), key), '事件：存粮偏低或菜畦空闲。'
        if action == 'feed_fish':
            return _pick(_ACTION_THOUGHTS['feed_fish'].get(arch, _ACTION_THOUGHTS['feed_fish']['default']), key), '事件：鱼塘今日尚未喂饱。'

    # 9. Goal-driven factor (avoid robotic "想继续推进手头的长期目标")
    if factor == 'goal':
        goal_pools = {
            'build_rocket': ('今天再做一点吧。', '再往前装一段，离升空又近一步。', '趁着有空，把小火箭再推进一点。'),
            'launch_rocket': ('终于等到这一刻了，去把小火箭送上天。', '小火箭已经就绪，去院里点起火来。'),
            'collect_rocket': ('去门口信箱取回小火箭的纪念包裹。', '终于寄到了，去拿回来摆到书架上。'),
            'build_garden': ('今天再把盆栽角往前拾掇一点。', '趁着有劲，接着搭院里的盆栽角。'),
            'renovate_courtyard': ('今天再把院子收拾出一小块来。', '顺着之前的想法，再摆弄一下院子。'),
        }
        if action in goal_pools:
            return _pick(goal_pools[action], key), f'长期心愿/项目驱动（因子=goal，动作={action}）。'
        # For aspirations tied to ordinary actions (reading, fishing, etc.), fall through to action pool with subtle continuity
        base_pool = _ACTION_THOUGHTS.get(action, {})
        opts = base_pool.get(arch) or base_pool.get('default')
        if opts:
            return _pick(opts, key), f'个人心愿驱动（因子=goal，动作={action}）。'
        return f'今天再多{phrase}一点吧。', f'个人心愿驱动（因子=goal，动作={action}）。'

    # 10. Need-driven factor
    if factor == 'need':
        if action.startswith('eat_'):
            return _pick(_ACTION_THOUGHTS['eat_stir_fry'].get(arch, _ACTION_THOUGHTS['eat_stir_fry']['default']), key), '饥饿需求驱动进食。'
        if action == 'prepare_meal':
            return _pick(_ACTION_THOUGHTS['prepare_meal'].get(arch, _ACTION_THOUGHTS['prepare_meal']['default']), key), '饥饿需求驱动备饭。'
        if action in ('rest', 'swing', 'stroll', 'observe_pond', 'bathe') and needs.get('fatigue', 0) >= 0.35:
            fatigue_pools = {
                'rest': ('稍微有点累了，先歇一会儿吧。', '感觉有些乏了，坐下来缓口气。'),
                'swing': ('有点累了，去树下慢慢荡会儿秋千松快下。', '脑子有点沉，去秋千上吹吹风。'),
                'stroll': ('坐得有点僵，去池边慢慢走几步。', '稍微有点乏，去水边透口气。'),
                'observe_pond': ('有点累了，去栈桥静静看看鱼解解乏。', '想去水边看会儿鱼，顺便缓一缓。'),
                'bathe': ('感觉有些乏了，去洗个热水澡松快一下。', '累了一阵，洗个澡舒服些。'),
            }
            return _pick(fatigue_pools[action], key), f'疲劳恢复需求驱动（动作={action}）。'
        if action in ('visit_public_place', 'use_phone', 'greet_visitor') and needs.get('social', 0) >= 0.35:
            social_pools = {
                'visit_public_place': ('一个人待久了有点闷，去湖畔茶亭走走。', '想出门见见人，去茶亭广场碰碰运气。'),
                'use_phone': ('待得有点闷，翻翻手机看看外面有什么消息。', '拿手机看两眼，听听外面的动静。'),
                'greet_visitor': ('正好想找人说说话，去院里招呼朋友。',),
            }
            return _pick(social_pools[action], key), f'社交需求驱动（动作={action}）。'

    # 11. Novelty factor
    if factor == 'novelty':
        novelty_pools = {
            'read_book': ('好一会儿没翻书了，去沙发读几页。', '换换节奏，拿本书看一会儿。'),
            'fishing': ('好一阵没去池边甩竿了，去试试手气。', '换换心情，去木栈桥钓会儿鱼。'),
            'swing': ('好久没去荡秋千了，去树下晃一会儿。', '换换节奏，去坐会儿秋千吹风。'),
            'stroll': ('在屋里待了阵子，去池边走走换换空气。', '好一会儿没出门走了，去水边转一圈。'),
            'write_notes': ('有阵子没动笔了，坐下来记几行东西。', '趁着安静，把最近的念头写一写。'),
            'use_computer': ('好一阵没上电脑看看了，去翻翻外面的新消息。',),
            'observe_pond': ('有一阵没去栈桥看鱼了，去瞧瞧它们。',),
            'visit_public_place': ('好一阵没去湖畔茶亭了，出门逛逛吧。',),
        }
        if action in novelty_pools:
            return _pick(novelty_pools[action], key), f'新鲜感因子驱动（动作={action}）。'
        return f'有一阵没{phrase}了，正好换换节奏。', f'新鲜感因子驱动（动作={action}）。'

    # 12. Time-of-day evening wind-down for cozy indoor actions
    if clock >= 19.5 and action in ('read_book', 'write_notes', 'bathe', 'use_phone') and factor in ('plan', 'personality'):
        evening_pools = {
            'read_book': ('天色暗下来了，窝在灯下看会儿书。', '晚上屋里安静，正好翻几页书。'),
            'write_notes': ('趁着晚上安静，把今天的事记下来。', '天黑了，在灯下写几行随笔。'),
            'bathe': ('忙了一天，洗个热水澡松快松快。', '天晚了，先去洗个澡舒坦些。'),
            'use_phone': ('晚上没什么事了，趴床上刷一会儿手机。',),
        }
        return _pick(evening_pools[action], key), f'晚间活动（因子={factor}，时间={clock:.1f}）。'

    # 13. Primary action + personality pool (handles plan / personality / social / default cleanly!)
    by_arch = _ACTION_THOUGHTS.get(action)
    if by_arch:
        pool = by_arch.get(arch) or by_arch.get('default')
        if pool:
            return _pick(pool, key), f'效用决策主导因子={factor or "default"}，动作={action}。'

    return f'眼下正好想{phrase}。', f'效用决策主导因子={factor or "default"}，动作={action}。'


def fallback_thought(kind, *, action='', char=None, seed=''):
    arch = archetype_of(char)
    key = f'fallback:{kind}:{action}:{arch}:{seed}'
    if kind == 'pre_sleep':
        pool = ('快到睡点了，早点上床吧。', '夜色深了，先去躺下休息。')
        return _pick(pool, key), '临近睡点且无其他合适活动，直接入睡。'
    if kind == 'gap_action':
        phrase = SHORT_PHRASES.get(action, ACTIVITY_LABELS.get(action, action))
        by_arch = _ACTION_THOUGHTS.get(action)
        if by_arch:
            pool = by_arch.get(arch) or by_arch.get('default')
            if pool:
                return _pick(pool, key), f'其余安排处于空档，顺位选择 {action}。'
        return f'眼下正好空着，顺便{phrase}。', f'其余安排处于空档，顺位选择 {action}。'
    if kind == 'rest':
        pool = (
            '算了，先歇一会儿吧。',
            '暂时不想折腾别的，先坐着缓会儿。',
            '先歇一歇，过会儿再看干点什么。',
        )
        return _pick(pool, key), '其余候选均暂不可用，回退为休息。'
    return '先站着缓一会儿吧。', '暂无可到达的活动设施。'


def plan_expression(
    *,
    top_action,
    secondary_actions,
    char=None,
    weather='clear',
    rocket=None,
    paused=False,
    commitments=(),
    carried=False,
    active_aspiration=None,
    has_yesterday_reflection=False,
    seed='',
):
    """Build natural first-person (primary, secondary, reason) for a local daily plan."""
    arch = archetype_of(char)
    rocket_stage = int((rocket or {}).get('stage', 0))

    primary_map = {
        'build_rocket': f'继续装小火箭（第{rocket_stage + 1}段）',
        'launch_rocket': '送装好的小火箭上天',
        'collect_rocket': '去信箱取小火箭纪念包裹',
        'fishing': '去池塘边甩竿钓鱼、看看水面动静',
        'use_computer': '查点外面的新鲜事记下来',
        'read_book': '在屋里静静翻几页喜欢的书',
        'visit_public_place': '去湖畔茶亭逛逛、碰碰邻居',
        'renovate_courtyard': '顺着想法把院子再收拾一下',
        'rest': '放慢步子，在屋里和院子里舒舒服服歇着',
        'observe_pond': '去栈桥看看池塘鱼群的新变化',
        'chop_wood': '劈些木柴把屋里备踏实',
        'feed_fish': '去栈桥把鱼塘里的小鱼喂饱',
        'plant_vegetables': '去菜畦翻土播一畦新菜',
        'plant_flowers': '给门廊的空花盆种上新花',
        'water_flowers': '照看门廊的花草、浇浇水',
        'write_notes': '坐下来把这阵子的念头写成随笔',
        'swing': '去树下荡会儿秋千吹吹风',
        'stroll': '沿着池边慢慢散会儿步',
    }
    if weather in ('rain', 'storm') and top_action not in ('build_rocket', 'use_computer', 'read_book'):
        primary = '趁着下雨留在屋里看书发呆'
    else:
        primary = primary_map.get(top_action, f'顺着心意{SHORT_PHRASES.get(top_action, top_action)}')

    sec_phrases = [SHORT_PHRASES.get(a, ACTIVITY_LABELS.get(a, a)) for a in secondary_actions[:2]]
    secondary = '，顺便'.join(sec_phrases) if sec_phrases else '留点随心走走和发呆的空档'

    # Compose a grounded, single-breath first-person thought for the day (NEVER naming personality labels!)
    key = f'plan:{arch}:{top_action}:{weather}:{seed}'
    if weather in ('rain', 'storm'):
        rain_thoughts = {
            'homebody': ('外面在下雨，今天就在屋里窝着看书、煮顿热饭，慢慢过。', '雨天哪儿也不想去，留屋里听雨翻书最舒坦。'),
            'craftsman': ('外面下着雨，今天先把屋里的事和笔记理一理，等放晴再接着忙院里。', '雨天不好动院里的活，先在屋里看书整东西。'),
            'explorer': ('外面下着雨，今天先在屋里翻翻书、上网查点新鲜事。', '雨天出不去，就在书桌和沙发间打发时光吧。'),
            'social': ('下雨天不好出门串门，先在屋里看看消息、记点好玩的事。', '外面下着雨，今天先窝屋里歇着，放晴再去茶亭。'),
            'default': ('外面在下雨，今天就在屋里安静待着，看看书、按自己的节奏慢慢过。', '雨天不急着出门，留在屋里慢慢做事和歇着。'),
        }
        reason = _pick(rain_thoughts.get(arch, rain_thoughts['default']), key)
        return primary, secondary, reason

    fragments = []
    if paused:
        fragments.append('把上次停下来的那段小火箭接上做完')
    elif commitments:
        c_act = commitments[0].get('action')
        c_phrase = SHORT_PHRASES.get(c_act, c_act or '约定好的事')
        fragments.append(f'还记着答应过要{c_phrase}')
    elif top_action == 'build_rocket':
        fragments.append('趁着有精神再装一段小火箭')
    elif top_action == 'launch_rocket':
        fragments.append('今天终于能送小火箭升空了')
    elif top_action == 'collect_rocket':
        fragments.append('去门口把小火箭纪念包裹取回来')

    if carried and len(fragments) < 2:
        fragments.append('把昨天没顾上做的心思补上')
    elif active_aspiration and len(fragments) < 1:
        asp_title = present_goal_title(active_aspiration)
        if asp_title:
            fragments.append(f'顺着「{asp_title}」再往前走一点')
    elif has_yesterday_reflection and len(fragments) < 2:
        fragments.append('接上昨晚记挂着的小念头')

    if fragments:
        body = '，也想'.join(fragments[:2])
        closers = {
            'homebody': '，其余时间就慢慢吃好歇好。',
            'craftsman': '，把该做的做稳当，空下来再歇着。',
            'explorer': '，顺便四处转转看看有没有新发现。',
            'social': '，空下来再去外面碰碰熟人聊几句。',
            'default': '，其余时间留给吃饭、歇着和随心逛逛。',
        }
        reason = f'今天想{body}{closers.get(arch, closers["default"])}'
    else:
        open_thoughts = {
            'explorer': (
                '今天想去池边转转，再翻点有意思的书和资料，看看能碰上什么新鲜事。',
                '想多去水边和外面看看，有空再查点想弄明白的事。',
            ),
            'craftsman': (
                '今天想把院里和手头的事一样样收拾踏实，不慌不忙把进度往前推。',
                '先顾着手头正事，把该干的做利落了，剩下的时间再歇着。',
            ),
            'homebody': (
                '今天慢慢来，好好吃顿热饭、窝着看会儿书，不想把日子排得太满。',
                '没有什么非赶不可的，在屋里和院子里舒舒服服过一天就好。',
            ),
            'social': (
                '空下来想去湖畔茶亭走走碰碰邻居，平时再记点好玩的事儿。',
                '今天想多留意些新鲜话题，得空就出门找熟人聊几句。',
            ),
            'default': (
                '手头的事按自己的节奏慢慢来，留出吃饭、歇着和四处转转的时间。',
                '今天不急不赶，先把挂念的小事做一做，剩下的时间随心过。',
            ),
        }
        reason = _pick(open_thoughts.get(arch, open_thoughts['default']), key)

    return primary, secondary, reason


# Event / replan player-facing phrasing (clean, natural, zero system words).
def replan_notice(event_kind, *, weather=None, guest_name='', action='', fallback=''):
    if event_kind == 'weather':
        if weather == 'storm':
            return '外面刮起大风雨了，室外先停一停，改留在屋里。'
        if weather == 'rain':
            return '外面下起雨了，顺势多在屋里待一会儿。'
        if weather == 'clear':
            return '天放晴了，可以出去院里走动走动。'
        return '天气变了，顺手调整一下接下来的安排。'
    if event_kind in ('visitor', 'invitation'):
        who = guest_name or '朋友'
        return f'{who}来了，先腾出时间招待一下。'
    if event_kind == 'player_suggestion':
        phrase = SHORT_PHRASES.get(action, '')
        return f'记下了你的提议，待会儿腾空去{phrase}。' if phrase else '记下了你的提议，待会儿腾出空来试试。'
    if event_kind == 'activity_failed':
        phrase = SHORT_PHRASES.get(action, '')
        return f'{phrase}这会儿不太顺手，先换别的做。' if phrase else '刚才那件事眼下做不成，先换点别的。'
    if event_kind == 'goal_changed':
        return '心里惦记的事有了新进展，接下来的安排也跟着挪一挪。'
    return fallback or '顺着眼下的变化，稍微调整了一下今天的安排。'


# Read-time sanitizer for legacy saved strings in existing SQLite worlds.
_LEGACY_PERSONALITY_RE = re.compile(r'^出于「[^」]+」的性格倾向，眼下正好想去(.+?)。$')
_LEGACY_PLAN_RE = re.compile(r'^按今天的生活安排，现在正好适合(.+?)。$')
_LEGACY_GOAL_RE = re.compile(r'^想继续推进手头的长期目标，先去(.+?)。$')
_LEGACY_NOVELTY_RE = re.compile(r'^有一阵子没(.+?)了，换换节奏。$')
_LEGACY_PLAN_REASON_RE = re.compile(r'^作为偏「[^」]+」的性子，今天想(.+)$')

_LEGACY_EXACT_THOUGHTS = {
    '饥饿已经到了临界值，先找吃的。': '肚子好饿，得找点吃的了。',
    '到了自然睡眠时间，或已经很累。': '夜深了，该上床睡觉了。',
    '夜深了，也有些困了，早点上床休息。': '天不早了，有点犯困，早点上床吧。',
    '床暂时用不了，先歇一会儿。': '实在累了，先缓口气吧。',
    '其他活动暂时做不了，先歇一会儿。': '算了，先歇一会儿吧。',
    '临近睡点，先上床休息。': '快到睡点了，早点上床吧。',
    '目前没有可到达的活动设施。': '先站着缓一会儿吧。',
    '饭后还有碗没洗，趁手收拾干净。': '刚用过的碗还放着，顺手洗干净吧。',
    '门口邮箱到了火箭纪念包裹，去取回屋里摆好。': '门口邮箱到了小火箭的纪念包裹，去取回屋里摆好。',
    '家里存粮不多了，先去菜畦种点菜。': '家里存粮不多了，去菜园种一小畦菜。',
    '鱼塘里的鱼今天还没吃饱，去木栈桥撒些饲料。': '今天还没喂鱼呢，去木栈桥撒把饲料。',
    '接着把之前暂停的火箭这一段装完。': '把上次停下来的那段小火箭接上装完。',
    '手头的事按节奏慢慢来，留出吃饭、休息和随心活动的时间。': '手头的事按自己的节奏慢慢来，留出吃饭、歇着和四处转转的时间。',
}


def sanitize_player_text(text, *, action='', char=None, seed=''):
    """Translate legacy robotic strings from older saves into natural character voice."""
    if not isinstance(text, str) or not text.strip():
        return text or ''
    s = text.strip()
    if s in _LEGACY_EXACT_THOUGHTS:
        return _LEGACY_EXACT_THOUGHTS[s]
    if _LEGACY_PERSONALITY_RE.match(s):
        thought, _ = choice_thought(action or 'read_book', factor='personality', char=char, seed=seed or s)
        return thought
    if _LEGACY_PLAN_RE.match(s):
        thought, _ = choice_thought(action or 'rest', factor='plan', char=char, seed=seed or s)
        return thought
    if _LEGACY_GOAL_RE.match(s):
        thought, _ = choice_thought(action or 'build_rocket', factor='goal', char=char, seed=seed or s)
        return thought
    m = _LEGACY_NOVELTY_RE.match(s)
    if m:
        thought, _ = choice_thought(action or 'rest', factor='novelty', char=char, seed=seed or s)
        return thought
    m = _LEGACY_PLAN_REASON_RE.match(s)
    if m:
        body = m.group(1).replace('同时留出吃饭、休息和自由活动的时间', '其余时间留给吃饭、歇着和随心逛逛')
        return f'今天想{body}'
    if '天气变为 ' in s or '天气变成了 ' in s:
        if 'storm' in s:
            return replan_notice('weather', weather='storm')
        if 'rain' in s:
            return replan_notice('weather', weather='rain')
        if 'clear' in s:
            return replan_notice('weather', weather='clear')
        return replan_notice('weather')
    if 'Utility AI' in s or '本地决策系统' in s or '本地跳过' in s or '本地插入' in s:
        return replan_notice('other')
    return s


def sanitize_activity_label(label, *, action=''):
    """Normalize legacy rigid activity labels from older saves."""
    if not isinstance(label, str) or not label.strip():
        return activity_label(action)
    legacy_labels = {
        '使用电脑': '在书桌用电脑',
        '吃炒菜和米饭': '吃热菜米饭',
        '吃一锅炖菜': '喝热炖菜',
        '扒饭': '安静扒饭',
        '在池塘边钓鱼': '在池边钓鱼',
        '在厨房备饭': '在厨房做饭',
        '洗碗并收回碗柜': '在水池边洗碗',
        '在院子里休息': '在院里歇着',
        '整理盆栽角': '收拾盆栽角',
        '照料盆栽角': '照看盆栽角',
        '播种蔬菜': '去菜畦种菜',
        '种花': '在门廊种花',
        '给花浇水': '给门廊的花浇水',
        '劈柴并把柴搬回家': '劈柴搬回屋里',
        '趴在床上玩手机': '趴在床上看手机',
        '在餐桌写东西': '在餐桌写点东西',
        '洗澡': '在浴室洗澡',
        '荡秋千': '在树下荡秋千',
        '组装火箭': '组装小火箭',
        '发射火箭': '发射小火箭',
        '取快递并摆好火箭手办': '去信箱取火箭包裹',
        '继续搬运': '搬运手里的东西',
        '睡觉': '在床上睡觉',
        '散步到池边看水': '在池边散步',
        '在栈桥观察鱼塘': '在栈桥看鱼',
        '在庭院接待朋友': '在院里招呼朋友',
        '布置院子': '收拾院子',
        '外出到湖畔茶亭广场': '去湖畔茶亭逛逛',
    }
    return legacy_labels.get(label.strip(), label.strip())
