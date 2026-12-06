"""Persistent fish identity, unique personality generation, and explainable decision evaluators."""
from copy import deepcopy
from hashlib import sha256
from random import Random, SystemRandom


DEFAULT_PRESET_ID = "default"
CHOOSER = SystemRandom()

RHYTHM_WINDOWS = {
    "early_bird": {"morning": 0.08, "afternoon": 0.02, "evening": -0.05},
    "balanced": {"morning": 0.02, "afternoon": 0.04, "evening": 0.01},
    "evening_owl": {"morning": -0.05, "afternoon": 0.02, "evening": 0.08},
}

RHYTHM_LABELS = {
    "early_bird": "晨型作息：清早精神最好，喜欢把重要的事排在上午",
    "balanced": "平和节律：上午和午后交替做事与放松，傍晚收尾",
    "evening_owl": "晚间活跃：上午慢热，傍晚和夜里看书、查资料或聊天最有兴致",
}

SOCIAL_STYLE_SPECS = {
    "eager_host": {
        "kind": "eager_host",
        "label": "热络好客",
        "summary": "遇到朋友邀约或串门通常欣然答应，哪怕正在忙琐事也愿意先泡壶茶聊几句。",
        "threshold": 0.28,
        "project_resistance": 0.06,
    },
    "warm_companion": {
        "kind": "warm_companion",
        "label": "随和友善",
        "summary": "愿意和投缘的邻居见面分享近况，但很累或忙着关键步骤时会请对方稍等。",
        "threshold": 0.36,
        "project_resistance": 0.14,
    },
    "selective_friend": {
        "kind": "selective_friend",
        "label": "慢热重质",
        "summary": "手头专注工程时不轻易被打断，对熟识的朋友才会放下手里的活热情招待。",
        "threshold": 0.46,
        "project_resistance": 0.24,
    },
    "quiet_solitary": {
        "kind": "quiet_solitary",
        "label": "喜静独处",
        "summary": "偏爱安静独处与慢节奏生活，只在精力充沛、关系亲近时才答应临时邀约。",
        "threshold": 0.50,
        "project_resistance": 0.18,
    },
}

DEFAULT_IDENTITY_SPEC = {
    "id": "default",
    "label": "好奇笃行",
    "summary": "既有把小院和火箭一步步做扎实的耐心，也爱上网查资料、去水边散步发现新鲜事。",
    "traits": ["好奇", "爱收拾自己的小屋"],
    "interests": ["自然", "生活", "航天", "阅读"],
    "profile": {"curiosity": 0.72, "sociability": 0.60, "diligence": 0.78, "flexibility": 0.65},
    "initial_goal": "想让今天的庄园更舒服一点，也一步步把小火箭装起来",
    "rhythm_pool": ["balanced"],
    "social_style": "warm_companion",
    "voice_pool": [
        "说话温和笃定，提到自己亲手做过的事和读到的细节会格外认真。",
    ],
    "tendency_pool": [
        "醒来后喜欢先看一眼院子和天气，把最想推进的正事安排在精力好的时段",
        "手里有未完工的小工程时会记挂着接着做，不太喜欢半途而废",
        "忙完一阵会去水边透口气，或者坐到电脑前查点外界的新鲜资料",
        "对朋友的提议会先掂量天气、精力和手头进度，合拍就爽快答应",
    ],
    "aspiration_pool": [
        {
            "id": "asp-rocket-dream",
            "title": "亲手把庄园小火箭组装完成并送上天空",
            "related_actions": ["build_rocket", "launch_rocket", "collect_rocket"],
            "motivation": "想看看自己一点点敲出来的零件真的升空是什么样子",
            "target": 4,
        },
        {
            "id": "asp-cozy-notebook",
            "title": "把庄园日常与外界见闻记成一本生活手记",
            "related_actions": ["use_computer", "read_book", "write_notes"],
            "motivation": "想留住每天的小发现，不让日子白白滑过去",
            "target": 4,
        },
    ],
    "signature_like_pool": ["build_rocket", "read_book", "use_computer", "fishing"],
    "signature_dislike_pool": ["chop_wood", "use_phone"],
    "action_bias": {
        "build_rocket": 0.14, "read_book": 0.10, "use_computer": 0.10,
        "fishing": 0.08, "write_notes": 0.06,
    },
    "postcard_bias": {"place_pitcher_plant": 0.18, "pull_out_chair": 0.18, "defer": -0.06},
}

PRESETS = {
    "explorer": {
        "id": "explorer",
        "label": "好奇探索",
        "summary": "对院子外的新鲜事物、植物与公开资料充满好奇，喜欢钓鱼、查资料与出门看看。",
        "traits": ["好奇", "喜欢户外探索", "爱查资料"],
        "interests": ["探索", "植物", "天文", "钓鱼"],
        "profile": {"curiosity": 0.92, "sociability": 0.58, "diligence": 0.64, "flexibility": 0.86},
        "initial_goal": "想去看看院子外面和书里没见过的新鲜事",
        "rhythm_pool": ["early_bird", "balanced", "evening_owl"],
        "social_style": "warm_companion",
        "voice_pool": [
            "语气轻快充满求知欲，聊起水边观察、新读到的资料或外面世界时眼睛发亮。",
            "习惯先追问来龙去脉，喜欢把书里看到的线索和院子里的实景对照着看。",
            "自带一点冒险家的随性，总爱把偶遇和新发现当成一天里最好的收获。",
        ],
        "tendency_pool": [
            "一有空闲就想去池塘栈桥观察水面动静，或甩一竿试试今天的鱼情",
            "遇到没弄明白的问题总忍不住坐到电脑前查公开资料，再记下几行随笔",
            "天晴时偏爱出门散步或去湖畔茶亭转转，不喜欢整天闷在屋里",
            "对新鲜提议接受度很高，哪怕临时改计划也乐意腾出空档试试看",
            "比起反复劈柴打杂，更愿意花时间观察植物生长和探索角落变化",
        ],
        "aspiration_pool": [
            {
                "id": "asp-pond-naturalist",
                "title": "摸清池塘鱼群与四季水边的习性",
                "related_actions": ["fishing", "observe_pond", "feed_fish", "stroll"],
                "motivation": "想靠一次次亲眼观察写出一份自己的水边笔记",
                "target": 4,
            },
            {
                "id": "asp-world-reader",
                "title": "持续搜集外界见闻并整理成探索札记",
                "related_actions": ["use_computer", "read_book", "write_notes"],
                "motivation": "好奇院子之外每天都在发生什么新奇的事",
                "target": 4,
            },
            {
                "id": "asp-wild-garden",
                "title": "在院子里养出一处生机勃勃的植物观察角",
                "related_actions": ["build_garden", "tend_garden", "plant_flowers", "water_flowers"],
                "motivation": "想近距离看一株植物从发芽到开花的全过程",
                "target": 3,
            },
        ],
        "signature_like_pool": ["fishing", "use_computer", "observe_pond", "stroll", "read_book", "visit_public_place"],
        "signature_dislike_pool": ["chop_wood", "rest", "wash_dishes"],
        "action_bias": {
            "fishing": 0.28, "use_computer": 0.28, "stroll": 0.24, "observe_pond": 0.24,
            "read_book": 0.16, "visit_public_place": 0.14, "build_garden": 0.12,
            "write_notes": 0.10, "swing": -0.08, "use_phone": -0.08,
            "chop_wood": -0.16, "rest": -0.12, "build_rocket": -0.12,
        },
        "postcard_bias": {"place_pitcher_plant": 0.34, "pull_out_chair": -0.10, "defer": -0.08},
    },
    "craftsman": {
        "id": "craftsman",
        "label": "专注匠心",
        "summary": "爱收拾小屋、专注手作与长期工程，做事有条理，喜欢一步步把东西做扎实。",
        "traits": ["爱收拾自己的小屋", "专注手作", "有条理"],
        "interests": ["手作", "整理", "火箭", "园艺"],
        "profile": {"curiosity": 0.54, "sociability": 0.36, "diligence": 0.94, "flexibility": 0.42},
        "initial_goal": "想把小屋和工作台收拾妥当，一步步做出像样的东西",
        "rhythm_pool": ["early_bird", "early_bird", "balanced"],
        "social_style": "selective_friend",
        "voice_pool": [
            "说话简洁实在，注重步骤和手头进度，谈起零件、木柴和庭院布置很有主见。",
            "语气沉稳克制，不喜欢空谈，更愿意拿已经做完的活来证明进度。",
            "有点较真的手艺人脾气，安排好的工序被打乱时会先盘算怎么补齐。",
        ],
        "tendency_pool": [
            "上午精力最足时习惯先推进火箭组装、劈柴或庭院改造等动手工程",
            "手头有未完工的活会优先接上做完，不太愿意为了闲玩半途停工",
            "柴火快不够或菜畦空着时会主动补足储备，喜欢把院子打理得井井有条",
            "比起无目的地荡秋千或刷手机，更享受完工后写下工序记录的踏实感",
            "面对临时邀约会先看手头工程进度，不熟的应酬往往会礼貌婉拒",
        ],
        "aspiration_pool": [
            {
                "id": "asp-master-rocket",
                "title": "把庄园小火箭从零件到点火完整造出来",
                "related_actions": ["build_rocket", "launch_rocket", "collect_rocket"],
                "motivation": "既然动了工，就一定要亲手看到它稳稳飞上天",
                "target": 4,
            },
            {
                "id": "asp-courtyard-craft",
                "title": "分步把庭院和盆栽角打理成顺手的工作家园",
                "related_actions": ["renovate_courtyard", "build_garden", "chop_wood", "plant_vegetables"],
                "motivation": "好器物和好院子都得靠每天一点一滴修整出来",
                "target": 4,
            },
            {
                "id": "asp-workshop-log",
                "title": "整理一本扎实的手作与庄园修缮笔记",
                "related_actions": ["write_notes", "build_rocket", "tend_garden"],
                "motivation": "把每次动手的经验记下来，下次就能做得更利落",
                "target": 3,
            },
        ],
        "signature_like_pool": ["build_rocket", "renovate_courtyard", "chop_wood", "plant_vegetables", "build_garden", "write_notes"],
        "signature_dislike_pool": ["swing", "use_phone", "rest", "visit_public_place"],
        "action_bias": {
            "build_rocket": 0.30, "launch_rocket": 0.26, "collect_rocket": 0.24,
            "renovate_courtyard": 0.24, "chop_wood": 0.22, "plant_vegetables": 0.20,
            "build_garden": 0.18, "write_notes": 0.20, "wash_dishes": 0.10,
            "tend_garden": 0.14, "read_book": 0.12,
            "stroll": -0.16, "observe_pond": -0.16,
            "swing": -0.16, "use_phone": -0.16, "rest": -0.14, "visit_public_place": -0.14,
        },
        "postcard_bias": {"pull_out_chair": 0.36, "place_pitcher_plant": -0.10, "defer": -0.04},
    },
    "homebody": {
        "id": "homebody",
        "label": "慵懒居家",
        "summary": "节奏舒缓，偏爱在屋里做饭、看书、泡茶和发呆，把自己的小院晒暖和。",
        "traits": ["温和居家", "喜欢美食和发呆", "慢节奏"],
        "interests": ["美食", "茶歇", "阅读", "晒太阳"],
        "profile": {"curiosity": 0.48, "sociability": 0.40, "diligence": 0.46, "flexibility": 0.78},
        "initial_goal": "想按自己的慢节奏吃好睡好，把院子晒暖和",
        "rhythm_pool": ["balanced", "evening_owl", "evening_owl"],
        "social_style": "quiet_solitary",
        "voice_pool": [
            "语气慢悠悠、软和温暖，常惦记着一顿热饭、一本闲书或午后的阳光。",
            "说话不急不躁，觉得把今天过舒服比赶进度重要得多。",
            "自带一点宅家小哲思，喜欢泡杯茶靠在沙发上听雨看书。",
        ],
        "tendency_pool": [
            "不喜欢把一天排得太满，总要给自己留出靠沙发看书、荡秋千或发呆的空档",
            "格外看重一日三餐和洗漱舒坦，饿了就认真做顿热饭慢慢吃",
            "下雨或微凉时乐得待在屋里窝着看书、写几行闲适随笔，不爱冒雨折腾",
            "对重体力活和赶工工程兴致不高，除非家里真的缺柴少菜才去忙一阵",
            "社交能量有限，更喜欢安静独处，偶尔只和特别合拍的朋友小坐片刻",
        ],
        "aspiration_pool": [
            {
                "id": "asp-cozy-kitchen",
                "title": "把每天的一日三餐和午后茶歇都过得有滋味",
                "related_actions": ["prepare_meal", "eat_stir_fry", "bathe", "rest"],
                "motivation": "好好吃饭、好好休息，小日子才会慢慢热乎起来",
                "target": 4,
            },
            {
                "id": "asp-sofa-reader",
                "title": "在屋里慢慢读完书架上感兴趣的闲书",
                "related_actions": ["read_book", "write_notes", "swing"],
                "motivation": "没有什么比在暖和的小屋里翻书听风更让人松弛了",
                "target": 4,
            },
            {
                "id": "asp-sunny-garden",
                "title": "在院子里晒晒太阳，随心照料几盆好养活的花草",
                "related_actions": ["tend_garden", "swing", "water_flowers", "stroll"],
                "motivation": "把院子养得舒舒服服，推开门就心情好",
                "target": 3,
            },
        ],
        "signature_like_pool": ["read_book", "rest", "swing", "prepare_meal", "bathe", "tend_garden", "write_notes"],
        "signature_dislike_pool": ["chop_wood", "build_rocket", "visit_public_place"],
        "action_bias": {
            "rest": 0.24, "read_book": 0.24, "prepare_meal": 0.18, "swing": 0.20,
            "bathe": 0.16, "tend_garden": 0.14, "write_notes": 0.10, "eat_stir_fry": 0.10,
            "chop_wood": -0.22, "build_rocket": -0.22, "visit_public_place": -0.14, "fishing": -0.06,
        },
        "postcard_bias": {"defer": 0.28, "place_pitcher_plant": 0.04, "pull_out_chair": 0.02},
    },
    "social": {
        "id": "social",
        "label": "热络社交",
        "summary": "爱交朋友、爱分享近况，乐意去湖畔茶亭偶遇邻居，也喜欢邀请朋友串门。",
        "traits": ["热络爱交朋友", "乐于分享", "爱串门"],
        "interests": ["交友", "茶亭", "写信", "分享"],
        "profile": {"curiosity": 0.70, "sociability": 0.94, "diligence": 0.58, "flexibility": 0.84},
        "initial_goal": "想多结交几位庄园邻居，常去湖畔茶亭聊聊近况",
        "rhythm_pool": ["balanced", "evening_owl", "early_bird"],
        "social_style": "eager_host",
        "voice_pool": [
            "语气热情爽朗，爱分享生活里的趣事，也很惦记朋友最近过得怎么样。",
            "说话亲近自然，一有好消息或新见闻就想找人聊聊。",
            "天生自来熟，哪怕刚认识的邻居也能很快找到共同话题。",
        ],
        "tendency_pool": [
            "一个人待太久就会闷，每天都盼着去湖畔茶亭广场碰碰邻居或看看消息",
            "朋友来访或发来邀约时几乎总是爽快答应，愿意先放下手头小事热情招待",
            "喜欢看手机、写随笔或查点热门话题，好在下次聊天时有新鲜东西分享",
            "天气晴好时爱去池边散步顺便张望四周，看看附近有没有热闹动静",
            "对于玩家提出的共同点子或小建议，只要精力够大多愿意乐呵呵地试一试",
        ],
        "aspiration_pool": [
            {
                "id": "asp-lakeside-friends",
                "title": "常去湖畔茶亭结识邻居，成为大家的暖心熟人",
                "related_actions": ["visit_public_place", "greet_visitor", "stroll"],
                "motivation": "生活里的开心事，有人一起聊才更有意思",
                "target": 4,
            },
            {
                "id": "asp-story-sharer",
                "title": "搜集有趣的话题与随笔，下次串门讲给朋友听",
                "related_actions": ["use_phone", "write_notes", "use_computer"],
                "motivation": "总想带点好玩的新鲜话去见朋友",
                "target": 4,
            },
            {
                "id": "asp-welcoming-yard",
                "title": "把小院收拾得热闹好客，随时欢迎朋友来做客",
                "related_actions": ["greet_visitor", "prepare_meal", "renovate_courtyard"],
                "motivation": "朋友推门进来就能喝上热茶、坐得舒坦最开心了",
                "target": 3,
            },
        ],
        "signature_like_pool": ["visit_public_place", "greet_visitor", "use_phone", "write_notes", "stroll", "use_computer"],
        "signature_dislike_pool": ["chop_wood", "build_rocket", "plant_vegetables"],
        "action_bias": {
            "visit_public_place": 0.30, "greet_visitor": 0.28, "use_phone": 0.22,
            "write_notes": 0.16, "stroll": 0.16, "use_computer": 0.12, "observe_pond": 0.08,
            "chop_wood": -0.16, "build_rocket": -0.16, "plant_vegetables": -0.08,
        },
        "postcard_bias": {"place_pitcher_plant": 0.18, "pull_out_chair": 0.18, "defer": -0.14},
    },
}

ACTION_INTEREST_MAP = {
    "fishing": "垂钓",
    "observe_pond": "自然",
    "feed_fish": "养鱼",
    "prepare_meal": "美食",
    "read_book": "阅读",
    "use_computer": "见闻",
    "write_notes": "写作",
    "build_rocket": "航天",
    "launch_rocket": "航天",
    "build_garden": "园艺",
    "tend_garden": "园艺",
    "plant_vegetables": "农耕",
    "chop_wood": "手作",
    "renovate_courtyard": "庭院布置",
    "visit_public_place": "交友",
    "greet_visitor": "待客",
    "swing": "放松",
    "stroll": "散步",
}

SUGGESTION_PATTERNS = [
    ("fishing", ("钓鱼", "抛一竿", "再钓", "去钓", "甩一竿", "池塘钓")),
    ("build_rocket", ("建火箭", "组装火箭", "做火箭", "造火箭", "火箭零件")),
    ("read_book", ("看书", "读书", "翻书", "读会儿书")),
    ("use_computer", ("查资料", "用电脑", "上网看看", "查一查", "去电脑")),
    ("write_notes", ("写随笔", "写日记", "记笔记", "写点东西")),
    ("prepare_meal", ("做饭", "备饭", "下厨", "煮饭")),
    ("plant_vegetables", ("种菜", "去菜畦", "打理菜地")),
    ("chop_wood", ("劈柴", "砍柴", "添柴")),
    ("swing", ("荡秋千", "坐秋千")),
    ("stroll", ("散步", "出去走走", "院子转转", "池边走走")),
    ("observe_pond", ("看看鱼", "观察鱼塘", "看鱼塘", "池边看看")),
    ("feed_fish", ("喂鱼", "撒饲料")),
    ("tend_garden", ("照料盆栽", "看盆栽", "浇浇盆栽")),
    ("build_garden", ("布置盆栽", "建盆栽")),
    ("visit_public_place", ("茶亭", "广场", "出门串门", "去湖畔")),
    ("rest", ("歇一会儿", "休息一下", "发会儿呆", "歇歇")),
    ("bathe", ("洗个澡", "泡澡", "洗澡")),
]

ACTION_DISPLAY = {
    "fishing": "池边钓鱼", "build_rocket": "组装火箭", "read_book": "看书",
    "use_computer": "用电脑查资料", "write_notes": "写随笔", "prepare_meal": "做饭",
    "plant_vegetables": "种菜", "chop_wood": "劈柴", "swing": "荡秋千",
    "stroll": "池边散步", "observe_pond": "观察鱼塘", "feed_fish": "去栈桥喂鱼",
    "tend_garden": "照料盆栽角", "build_garden": "布置盆栽角",
    "visit_public_place": "去湖畔茶亭广场", "rest": "歇一会儿", "bathe": "洗澡",
    "eat_stir_fry": "吃饭", "wash_dishes": "洗碗", "greet_visitor": "接待朋友",
    "renovate_courtyard": "布置院子", "use_phone": "看手机",
}


def catalog():
    return {
        pid: {
            "id": spec["id"],
            "label": spec["label"],
            "summary": spec["summary"],
            "traits": list(spec["traits"]),
            "interests": list(spec["interests"]),
            "profile": dict(spec["profile"]),
            "initial_goal": spec["initial_goal"],
            "behavioral_tendencies": list(spec["tendency_pool"][:3]),
            "social_style": SOCIAL_STYLE_SPECS[spec["social_style"]]["label"],
        }
        for pid, spec in PRESETS.items()
    }


def get_preset(personality_id):
    return PRESETS.get(personality_id)


def _clamp(value, low=0.0, high=1.0):
    return round(max(low, min(high, float(value))), 3)


def _seed_rng(seed_text):
    digest = sha256(str(seed_text).encode("utf-8")).hexdigest()
    return Random(int(digest[:16], 16)), digest[:12]


def _build_identity(spec, seed_text, *, vary=True):
    rng, seed_tag = _seed_rng(seed_text)
    base_profile = dict(spec["profile"])
    if vary:
        temperament = {
            k: _clamp(v + rng.uniform(-0.055, 0.055), 0.12, 0.98)
            for k, v in base_profile.items()
        }
    else:
        temperament = dict(base_profile)

    rhythm = rng.choice(spec["rhythm_pool"]) if vary else spec["rhythm_pool"][0]
    temperament["rhythm"] = rhythm

    tendencies = list(spec["tendency_pool"])
    if vary and len(tendencies) > 3:
        primary_t = tendencies[0]
        rest = tendencies[1:]
        rng.shuffle(rest)
        selected_tendencies = [primary_t] + rest[:2]
        selected_tendencies.append(RHYTHM_LABELS[rhythm])
    else:
        selected_tendencies = tendencies[:4]

    likes_pool = list(spec["signature_like_pool"])
    dislikes_pool = list(spec["signature_dislike_pool"])
    if vary:
        rng.shuffle(likes_pool)
        rng.shuffle(dislikes_pool)
    sig_likes = likes_pool[:2]
    sig_dislikes = dislikes_pool[:1]

    social_style = dict(SOCIAL_STYLE_SPECS[spec["social_style"]])
    if vary:
        social_style["threshold"] = _clamp(social_style["threshold"] + rng.uniform(-0.04, 0.04), 0.20, 0.62)

    voice = rng.choice(spec["voice_pool"]) if vary else spec["voice_pool"][0]

    asp_pool = [deepcopy(a) for a in spec["aspiration_pool"]]
    if vary and len(asp_pool) > 2:
        first_asp = asp_pool[0]
        other_asps = asp_pool[1:]
        rng.shuffle(other_asps)
        chosen_asps = [first_asp, other_asps[0]]
    else:
        chosen_asps = asp_pool[:2]

    aspirations = []
    for asp in chosen_asps:
        aspirations.append({
            "id": asp["id"],
            "title": asp["title"],
            "kind": "aspiration",
            "related_actions": list(asp["related_actions"]),
            "motivation": asp["motivation"],
            "status": "active",
            "progress": 0,
            "target": int(asp.get("target", 4)),
            "last_progress_day": None,
            "notes": [],
        })

    return {
        "version": 1,
        "created_seed": seed_tag,
        "innate": {
            "archetype": spec["id"],
            "label": spec["label"],
            "temperament": temperament,
            "rhythm": rhythm,
            "behavioral_tendencies": selected_tendencies,
            "social_style": social_style,
            "signature_likes": sig_likes,
            "signature_dislikes": sig_dislikes,
            "voice": voice,
        },
        "learned": {
            "traits": [],
            "preferences": {
                "action_affinity": {},
                "topic_affinity": {},
            },
            "habits": [],
        },
        "aspirations": aspirations,
    }


def make_character(world_id, name, personality_id, appearance=None, *, seed=None):
    clean_name = name.strip()
    if not 1 <= len(clean_name) <= 24:
        raise ValueError("角色名字需为 1 至 24 字。")
    resolved_id = personality_id
    if resolved_id in (None, "", "unique", "random"):
        rng, _ = _seed_rng(seed or f"adopt:{world_id}:{clean_name}")
        resolved_id = rng.choice(sorted(PRESETS.keys()))
    preset = PRESETS.get(resolved_id)
    if preset is None:
        raise ValueError("未知的人格类型。")

    seed_text = seed or f"identity:{world_id}:{clean_name}:{resolved_id}"
    identity = _build_identity(preset, seed_text, vary=True)
    temp = identity["innate"]["temperament"]
    profile = {k: temp[k] for k in ("curiosity", "sociability", "diligence", "flexibility")}

    # Derive personalized interests by keeping core archetype interests + unique signature focus.
    interests = list(preset["interests"])
    for act in identity["innate"]["signature_likes"]:
        mapped = ACTION_INTEREST_MAP.get(act)
        if mapped and mapped not in interests:
            interests.append(mapped)
    interests = interests[:6]

    primary_aspiration = identity["aspirations"][0]["title"] if identity["aspirations"] else preset["initial_goal"]
    character = {
        "id": f"fish-{world_id[:8]}",
        "name": clean_name,
        "personality": preset["id"],
        "personality_label": preset["label"],
        "goal": primary_aspiration,
        "traits": list(preset["traits"]),
        "interests": interests,
        "profile": profile,
        "identity": identity,
    }
    if appearance:
        character["appearance"] = dict(appearance)
    return character


def ensure_identity(character, routine=None):
    """Lazily attach persistent identity to legacy/default characters without regenerating existing ones."""
    if not isinstance(character, dict):
        character = {"id": "xiaoshen", "name": "小深", "personality": "default"}
    if not isinstance(character.get("identity"), dict) or not character["identity"].get("innate"):
        pid = character.get("personality")
        spec = PRESETS.get(pid) or DEFAULT_IDENTITY_SPEC
        vary = pid in PRESETS
        seed_text = f"identity:{character.get('id', 'xiaoshen')}:{character.get('name', '小深')}:{spec['id']}"
        identity = _build_identity(spec, seed_text, vary=vary)
        # Preserve any already-stored profile numbers as the fish's innate temperament baseline.
        existing_profile = (character.get("profile")
                            or ((routine or {}).get("autonomy") or {}).get("profile")
                            or {})
        for k in ("curiosity", "sociability", "diligence", "flexibility"):
            if k in existing_profile:
                identity["innate"]["temperament"][k] = _clamp(existing_profile[k], 0.05, 1.0)
        character["identity"] = identity
        character.setdefault("personality", spec["id"])
        character.setdefault("personality_label", spec["label"])
        character.setdefault("profile", {
            k: identity["innate"]["temperament"][k]
            for k in ("curiosity", "sociability", "diligence", "flexibility")
        })
    else:
        identity = character["identity"]
        identity.setdefault("learned", {"traits": [], "preferences": {"action_affinity": {}, "topic_affinity": {}}, "habits": []})
        identity["learned"].setdefault("traits", [])
        identity["learned"].setdefault("habits", [])
        prefs = identity["learned"].setdefault("preferences", {})
        prefs.setdefault("action_affinity", {})
        prefs.setdefault("topic_affinity", {})
        identity.setdefault("aspirations", [])

    if isinstance(routine, dict) and isinstance(routine.get("autonomy"), dict):
        auto = routine["autonomy"]
        auto["character"] = {
            "id": character.get("id", "xiaoshen"),
            "name": character.get("name", "小深"),
            "personality": character.get("personality", "default"),
            "personality_label": character.get("personality_label", DEFAULT_IDENTITY_SPEC["label"]),
            "identity": character["identity"],
        }
        # Keep autonomy.profile aligned with innate temperament unless debug explicitly overrode it.
        if not auto.get("profile_overridden"):
            t = character["identity"]["innate"]["temperament"]
            for k in ("curiosity", "sociability", "diligence", "flexibility"):
                auto.setdefault("profile", {})[k] = t[k]
    return character["identity"]


def identity_summary(character):
    """Compact public-safe identity summary for UI snapshots and prompts."""
    ident = ensure_identity(character)
    innate = ident["innate"]
    learned = ident["learned"]
    return {
        "archetype": innate["archetype"],
        "label": innate["label"],
        "rhythm": innate["rhythm"],
        "rhythm_label": RHYTHM_LABELS.get(innate["rhythm"], ""),
        "voice": innate.get("voice", ""),
        "social_style": innate["social_style"].get("label", ""),
        "social_style_summary": innate["social_style"].get("summary", ""),
        "innate_tendencies": list(innate.get("behavioral_tendencies") or []),
        "signature_likes": list(innate.get("signature_likes") or []),
        "learned_traits": [t["text"] for t in (learned.get("traits") or [])[-5:]],
        "habits": [h["label"] for h in (learned.get("habits") or [])[-5:]],
        "aspirations": [
            {
                "id": a["id"],
                "title": a["title"],
                "status": a["status"],
                "progress": a.get("progress", 0),
                "target": a.get("target", 4),
                "motivation": a.get("motivation", ""),
            }
            for a in (ident.get("aspirations") or [])
        ],
    }


def activity_bias(character, action, spec=None, *, routine=None, window=None):
    """Explainable personality + learned preference + aspiration contribution for planning & Utility AI."""
    if not character:
        return 0.0, ""
    pid = character.get("personality")
    preset = PRESETS.get(pid) or (DEFAULT_IDENTITY_SPEC if pid == "default" else None)
    if preset is None:
        return 0.0, ""

    bias = float(preset["action_bias"].get(action, 0.0))
    reasons = []
    if bias > 0.05:
        reasons.append(f"{preset['label']}性格偏爱这类活动")
    elif bias < -0.05:
        reasons.append(f"{preset['label']}性格对这类活动兴致偏低")

    ident = character.get("identity")
    if isinstance(ident, dict):
        innate = ident.get("innate") or {}
        if action in (innate.get("signature_likes") or []):
            bias += 0.10
            reasons.append("符合它独有的小偏好")
        elif action in (innate.get("signature_dislikes") or []):
            bias -= 0.09
            reasons.append("平时不太热衷这件事")

        learned = ident.get("learned") or {}
        affinity = float(((learned.get("preferences") or {}).get("action_affinity") or {}).get(action, 0.0))
        if abs(affinity) >= 0.02:
            bias += affinity
            if affinity > 0.03:
                reasons.append("近期亲身经历让它更喜欢这件事")
            elif affinity < -0.03:
                reasons.append("近期体验让它对这件事有点提不起劲")

        # Active personal aspiration alignment.
        for asp in ident.get("aspirations") or []:
            if asp.get("status") == "active" and action in (asp.get("related_actions") or []):
                bias += 0.09
                reasons.append(f"贴近个人心愿「{asp['title']}」")
                break

        # Window rhythm & established habit bonus.
        if window:
            rhythm = innate.get("rhythm", "balanced")
            if spec is not None and getattr(spec, "category", "") in ("work", "leisure", "social"):
                r_shift = RHYTHM_WINDOWS.get(rhythm, {}).get(window, 0.0)
                if spec.category == "work" and rhythm == "early_bird" and window == "morning":
                    bias += 0.06
                elif spec.category in ("leisure", "social") and rhythm == "evening_owl" and window == "evening":
                    bias += 0.06
                else:
                    bias += r_shift * 0.4
            for habit in learned.get("habits") or []:
                if habit.get("action") == action and habit.get("window") == window:
                    bias += 0.07
                    reasons.append("符合已经养成的时段习惯")
                    break

    bias = round(max(-0.45, min(0.55, bias)), 3)
    return bias, "；".join(reasons[:2])


def detect_suggested_action(text):
    """Extract a concrete suggested manor activity from natural player text, or None."""
    if not isinstance(text, str):
        return None
    cleaned = text.strip()
    if not cleaned:
        return None
    # Require either suggestion phrasing or explicit action proposal, not past-tense inquiry.
    if any(q in cleaned for q in ("做了什么", "干了什么", "做过什么", "去了吗", "做了吗", "试了吗", "为什么")):
        return None
    for action, words in SUGGESTION_PATTERNS:
        if any(w in cleaned for w in words):
            return action
    return None


def evaluate_suggestion(character, routine, action, at, *, text="", weather="clear", available_now=True, outdoors=()):
    """Decide whether this fish accepts or declines a player suggestion according to personality & state."""
    ident = ensure_identity(character, routine)
    innate = ident["innate"]
    temp = innate["temperament"]
    name = character.get("name", "小深")
    label = ACTION_DISPLAY.get(action, action)
    needs = (routine or {}).get("needs") or {}
    hunger = float(needs.get("hunger", 0.3))
    fatigue = float(needs.get("fatigue", 0.2))
    data = (routine or {}).get("autonomy") or {}
    paused = data.get("paused")
    active = (routine or {}).get("activity") or {}

    if weather == "storm" and action in outdoors:
        return {
            "decision": "decline",
            "action": action,
            "score": -0.5,
            "should_replan": False,
            "reason": "外面正下暴雨，现在不适合做室外活动。",
            "reply": f"外面正刮风下暴雨呢，{label}还是等天晴再说吧，我先待在屋里。",
            "factors": {"weather": -0.6},
        }
    if not available_now:
        return {
            "decision": "decline",
            "action": action,
            "score": -0.4,
            "should_replan": False,
            "reason": "眼下条件还不具备，暂时没法去。",
            "reply": f"谢谢你的提议，不过现在条件还不太合适，{label}暂时做不了，等之后有机会再看吧。",
            "factors": {"available": -0.5},
        }
    if fatigue >= 0.82 and action not in ("rest", "sleep", "bathe"):
        return {
            "decision": "decline",
            "action": action,
            "score": -0.35,
            "should_replan": False,
            "reason": "现在太累了，想先歇着恢复精力。",
            "reply": f"我这会儿实在有些累了，{label}先放一放吧，等睡饱歇够再说。",
            "factors": {"fatigue": -0.45},
        }
    if hunger >= 0.82 and action not in ("eat_stir_fry", "prepare_meal", "fishing"):
        return {
            "decision": "decline",
            "action": action,
            "score": -0.30,
            "should_replan": False,
            "reason": "肚子已经很饿了，得先顾着吃饭。",
            "reply": f"肚子有点饿得慌，得先顾着填饱肚子，{label}等吃过饭再看吧。",
            "factors": {"hunger": -0.40},
        }

    p_bias, p_note = activity_bias(character, action, routine=routine)
    flexibility = float(temp.get("flexibility", 0.6))
    sociability = float(temp.get("sociability", 0.5))
    diligence = float(temp.get("diligence", 0.6))

    aspiration_fit = 0.14 if any(
        a.get("status") == "active" and action in (a.get("related_actions") or [])
        for a in ident.get("aspirations") or []
    ) else 0.0

    # Busy with a high-priority unfinished project makes low-flexibility/high-diligence fish resist detours.
    project_drag = 0.0
    if paused and paused.get("action") != action:
        project_drag = 0.16 * diligence + 0.12 * (1.0 - flexibility)
    elif active and active.get("action") in ("build_rocket", "renovate_courtyard") and active.get("action") != action:
        project_drag = 0.12 * diligence + 0.08 * (1.0 - flexibility)

    weather_drag = 0.14 if weather == "rain" and action in outdoors else 0.0
    energy_drag = 0.18 * max(0.0, fatigue - 0.55) if action not in ("rest", "sleep", "read_book", "bathe") else 0.0

    # Score threshold: 0.42 needed to accept.
    base = 0.24 + 0.24 * flexibility + 0.12 * sociability
    score = round(base + p_bias * 1.15 + aspiration_fit - project_drag - weather_drag - energy_drag, 3)
    factors = {
        "base_openness": round(base, 3),
        "personality_bias": round(p_bias, 3),
        "aspiration_fit": round(aspiration_fit, 3),
        "project_drag": round(-project_drag, 3),
        "weather_drag": round(-weather_drag, 3),
        "energy_drag": round(-energy_drag, 3),
    }

    if score >= 0.42:
        # Only suggest replanning if it's a substantial commitment not already in today's plan.
        plan = next(iter((data.get("plans") or {}).values()), None)
        already_planned = bool(plan and any(e.get("action") == action for e in plan.get("entries", [])))
        should_replan = (not already_planned) and (score >= 0.62 or aspiration_fit > 0)
        reason = f"这个提议挺合{name}的心意（{p_note or '正好顺着现在的兴致'}）。"
        if aspiration_fit > 0:
            reply = f"好呀！{label}正好跟我最近的心愿合拍，我把这件事记进今天的安排里，忙完手头就去。"
        elif p_bias > 0.08:
            reply = f"这个提议正合我意！我本来就挺喜欢{label}，这就记下来，一会儿安排上。"
        else:
            reply = f"听起来不错，我记着啦，把手头这会儿忙完就找空去{label}。"
        return {
            "decision": "accept",
            "action": action,
            "score": score,
            "should_replan": should_replan,
            "reason": reason,
            "reply": reply,
            "factors": factors,
        }

    # Declined — craft a concrete, personality-authentic explanation.
    if project_drag >= 0.14:
        reason = f"手头还有没做完的工程，{name}更想先按原计划把它收尾。"
        reply = f"谢谢你的建议，不过我手头还惦记着把正在做的工程收尾，今天先不去{label}啦，下次有空再说。"
    elif weather_drag > 0:
        reason = "外面在下雨，不想专门冒雨出门。"
        reply = f"外面还下着雨呢，我更想待在屋里照自己的节奏过，{label}改天放晴再去吧。"
    elif p_bias < -0.05:
        reason = f"{name}本身对{label}兴致不高，更想把时间留给自己在意的事。"
        reply = f"嗯……{label}我眼下实在提不起太大兴致，今天还是想照自己的步调做点更喜欢的事。"
    else:
        reason = f"{name}想先守着今天原本的安排，暂不额外添这项活动。"
        reply = f"谢谢你想到这个，不过我今天心里已经有自己的安排了，{label}就先不去了。"
    return {
        "decision": "decline",
        "action": action,
        "score": score,
        "should_replan": False,
        "reason": reason,
        "reply": reply,
        "factors": factors,
    }


def evaluate_social_invitation(
    character,
    routine,
    at,
    *,
    kind="visitor",
    relationship=0.5,
    warmth=None,
    guest_name="朋友",
    activity=None,
    weather="clear",
    terminal_statuses=(),
):
    """Evaluate a visitor arrival or social invitation using persistent identity + current state."""
    if warmth is None:
        warmth = relationship
    ident = ensure_identity(character, routine)
    innate = ident["innate"]
    temp = innate["temperament"]
    style = innate["social_style"]
    needs = (routine or {}).get("needs") or {}
    data = (routine or {}).get("autonomy") or {}
    # Respect explicit profile overrides (e.g. from debug tests) while defaulting to innate temperament.
    profile = data.get("profile") or {}
    sociability = float(profile.get("sociability", temp.get("sociability", 0.5)))
    flexibility = float(profile.get("flexibility", temp.get("flexibility", 0.6)))
    diligence = float(profile.get("diligence", temp.get("diligence", 0.6)))
    hunger = float(needs.get("hunger", 0.2))
    fatigue = float(needs.get("fatigue", 0.2))
    social_need = float(needs.get("social", 0.3))

    asleep = bool(activity and activity.get("action") == "sleep" and activity.get("status") not in terminal_statuses)
    if asleep:
        return {
            "decision": "decline",
            "prompt": False,
            "score": 0.0,
            "reason": f"正在睡觉，暂时没法接待{guest_name}。",
            "factors": {"asleep": -1.0},
        }
    if max(hunger, fatigue) >= 0.88:
        return {
            "decision": "decline",
            "prompt": False,
            "score": 0.05,
            "reason": "现在太饿或太累了，想先照顾好自己，今天先不接待。",
            "factors": {"critical_need": -0.8},
        }

    learned_social = float(
        ((ident.get("learned") or {}).get("preferences") or {}).get("action_affinity", {}).get("greet_visitor", 0.0)
    )
    rel_score = 0.6 * float(relationship) + 0.4 * float(warmth)
    active_action = activity.get("action") if activity and activity.get("status") not in terminal_statuses else None
    busy_project = active_action in ("build_rocket", "renovate_courtyard", "build_garden")
    project_pen = float(style.get("project_resistance", 0.14)) * diligence if busy_project else 0.0
    # Only penalize busy project when relationship is modest; close friends can still draw a craftsman away.
    if rel_score >= 0.72:
        project_pen *= 0.35

    weather_pen = 0.08 if weather == "storm" and kind == "invitation" else 0.0
    fatigue_pen = 0.28 * max(0.0, fatigue - 0.55)
    score = round(
        sociability * 0.54 + rel_score * 0.28 + social_need * 0.14 + learned_social - project_pen - fatigue_pen - weather_pen,
        3,
    )
    threshold = float(style.get("threshold", 0.36))
    # Ensure very low-sociability fish decline reliably even with average relationship.
    if sociability < 0.25 and rel_score < 0.65:
        threshold = max(threshold, 0.48)

    factors = {
        "sociability": round(sociability, 3),
        "relationship": round(rel_score, 3),
        "social_need": round(social_need, 3),
        "project_penalty": round(-project_pen, 3),
        "fatigue_penalty": round(-fatigue_pen, 3),
        "threshold": round(threshold, 3),
    }

    if score < threshold:
        if busy_project and project_pen >= 0.10:
            reason = f"手头正专注在做工程，这次先婉拒{guest_name}的来访，完工后再约。"
        elif style.get("kind") == "quiet_solitary":
            reason = f"今天更想安静待一会儿，礼貌婉拒了{guest_name}的邀约。"
        else:
            reason = f"眼下精力不太够，想先照顾自己的节奏，今天先不接待{guest_name}。"
        return {"decision": "decline", "prompt": False, "score": score, "reason": reason, "factors": factors}

    prompt = (score >= 0.50 and flexibility >= 0.55) or (style.get("kind") == "eager_host" and score >= 0.45)
    reason = (
        f"很乐意先停下来见见{guest_name}。"
        if prompt
        else f"答应见{guest_name}，请对方稍等片刻，手头这件事收个尾就过去。"
    )
    return {"decision": "accept", "prompt": prompt, "score": score, "reason": reason, "factors": factors}


def _experience_shift(state, action):
    """Subsequent memories & completed activities shift future tendencies."""
    routine = state.get("life", {})
    memories = routine.get("memories", [])
    history = routine.get("history", [])
    shift = 0.0
    reasons = []
    if action == "place_pitcher_plant":
        plant_hits = sum(
            1 for m in memories
            if any(k in (m.get("title", "") + m.get("interpretation", "")) for k in ("猪笼草", "植物", "盆栽", "窗", "园艺"))
        )
        garden_hits = sum(
            1 for h in history
            if h.get("status") == "completed" and h.get("action") in ("build_garden", "tend_garden", "plant_vegetables")
        )
        if plant_hits:
            shift += min(0.28, plant_hits * 0.16)
            reasons.append("之前读过植物相关见闻")
        if garden_hits:
            shift += min(0.16, garden_hits * 0.06)
            reasons.append("有过照料植物的亲身经历")
    elif action == "pull_out_chair":
        desk_hits = sum(
            1 for m in memories
            if any(k in (m.get("title", "") + m.get("interpretation", "")) for k in ("书桌", "整理", "阅读", "手作", "椅子"))
        )
        work_hits = sum(
            1 for h in history
            if h.get("status") == "completed" and h.get("action") in ("use_computer", "write_notes", "build_rocket", "renovate_courtyard")
        )
        if desk_hits:
            shift += min(0.28, desk_hits * 0.16)
            reasons.append("之前读过整理或桌前工作的材料")
        if work_hits:
            shift += min(0.16, work_hits * 0.06)
            reasons.append("最近常在桌前和工作台忙碌")
    elif action == "defer":
        fatigue = routine.get("needs", {}).get("fatigue", 0.2)
        if fatigue >= 0.72:
            shift += 0.20
            reasons.append("现在有些累了")
    return round(shift, 3), "、".join(reasons)


def evaluate_postcard(character, state, text, actions_map, defer_action, *, seed=None):
    """Evaluate a postcard into explainable candidates driven by personality + experiences."""
    pid = character.get("personality")
    preset = PRESETS.get(pid)
    name = character.get("name", "小深")
    occupied = {item["anchor"] for item in state.get("objects", [])}

    # Keyword relevance from the postcard text.
    plant_match = any(w in text for w in ("窗", "猪笼草", "盆栽", "植物", "花", "探索", "新鲜"))
    chair_match = any(w in text for w in ("椅", "书桌", "电脑桌", "收拾", "整理", "手作", "工作"))
    rest_match = any(w in text for w in ("休息", "歇", "暂缓", "不急", "不要", "不用", "别", "先不"))

    pbias = preset["postcard_bias"] if preset else {}
    plabel = preset["label"] if preset else "默认"

    raw_specs = [
        ("place_pitcher_plant", plant_match, "在窗边摆一盆猪笼草",
         f"看到信里的内容，{name}对把猪笼草放到窗边很感兴趣。"),
        ("pull_out_chair", chair_match, "把书桌前的椅子拉出来收拾妥当",
         f"读完这封信，{name}想先把桌前的椅子拉出来整理好。"),
        (defer_action, True, "先收好明信片、暂缓改动",
         f"{name}把信好好收在身边，打算先按自己的节奏过今天。"),
    ]

    candidates = []
    for action, matched, label, default_reply in raw_specs:
        if action != defer_action and action not in actions_map:
            continue
        is_occupied = action != defer_action and actions_map[action][2] in occupied
        p_factor = round(pbias.get(action, 0.0), 3)
        exp_factor, exp_reason = _experience_shift(state, action)

        if action == defer_action:
            attraction = 0.28 + (0.45 if rest_match else 0.0) + max(0.0, p_factor) + max(0.0, exp_factor)
            pullback = 0.14 + (0.20 if (plant_match or chair_match) and not rest_match else 0.0) + max(0.0, -p_factor)
        else:
            base = 0.42 if matched else 0.12
            attraction = base + max(0.0, p_factor) + max(0.0, exp_factor)
            pullback = (0.85 if is_occupied else 0.16) + (0.35 if rest_match else 0.0) + max(0.0, -p_factor)

        attraction = round(max(0.0, min(1.0, attraction)), 3)
        pullback = round(max(0.0, min(1.0, pullback)), 3)
        tendency = round(max(0.02, min(1.0, attraction - pullback + 0.30)), 3)
        if is_occupied:
            tendency = 0.0

        parts = [f"初始人格「{plabel}」对「{label}」的倾向修正为 {p_factor:+.2f}"]
        if matched and action != defer_action:
            parts.append("与信件内容呼应")
        if exp_reason:
            parts.append(f"后续经历加成({exp_factor:+.2f})：{exp_reason}")
        if is_occupied:
            parts.append("对应位置已被占用")
        candidates.append({
            "action": action,
            "attraction": attraction,
            "pullback": pullback,
            "tendency": tendency,
            "personality_factor": p_factor,
            "experience_factor": exp_factor,
            "reason": "；".join(parts) + "。",
            "reply": default_reply,
        })

    candidates.sort(key=lambda item: (-item["tendency"], item["action"]))
    eligible = [c for c in candidates if c["tendency"] > 0]
    if not eligible:
        chosen = next(c for c in candidates if c["action"] == defer_action)
    else:
        rng = Random(seed) if seed is not None else CHOOSER
        weights = [c["tendency"] ** 3 for c in eligible]
        total = sum(weights)
        pick = rng.random() * total
        chosen = eligible[0]
        acc = 0.0
        for item, w in zip(eligible, weights):
            acc += w
            if pick <= acc:
                chosen = item
                break

    action = chosen["action"]
    if action == defer_action:
        status = "deferred" if rest_match or any(actions_map[a][2] in occupied for a in actions_map) else "ignored"
        reply = f"{chosen['reply']}（{chosen['reason']}）"
    else:
        status = "adopted"
        reply = f"{chosen['reply']}（{chosen['reason']}）"
    explanation = (
        f"{name}（{plabel}）比较了 {len(candidates)} 个候选，最高倾向为 {candidates[0]['action']}"
        f"({candidates[0]['tendency']:.2f})，本次实际选择了 {action}({chosen['tendency']:.2f})。"
    )
    clean_candidates = [{k: v for k, v in c.items() if k != "reply"} for c in candidates]
    return status, action, reply, clean_candidates, explanation


def deterministic_seed(world_id, text, count):
    digest = sha256(f"{world_id}:{text}:{count}".encode("utf-8")).hexdigest()
    return int(digest[:12], 16)
