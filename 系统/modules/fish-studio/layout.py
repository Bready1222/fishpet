"""Render a portrait post from one verified original drawing."""
import json
import os
import re
import sys
from pathlib import Path
from functools import lru_cache
from PIL import Image, ImageDraw, ImageFilter, ImageFont, ImageOps

def lines(draw, text, font, width):
    rows = []
    for paragraph in text.splitlines():
        row = ''
        for char in paragraph:
            if row and draw.textlength(row + char, font=font) > width:
                rows.append(row.rstrip())
                row = ''
            row += char
        rows.append(row.rstrip())
    return rows

def text_card(spec):
    w, h = 1080, (1920 if spec.get('video') else 1440)
    dark = spec['theme'] == 'night'
    warm = spec['index'] % 2 == 0
    upper, lower = (('#ffb88d', '#f2aa94') if warm else ('#fac4d8', '#dfa5bc')) if dark else ('#dcdafa', '#bfcaed')
    bg = Image.new('RGB', (w, h))
    grad = ImageDraw.Draw(bg)
    rgb = lambda s: bytes.fromhex(s[1:])
    for y in range(h):
        t = y / (h-1)
        grad.line((0, y, w, y), fill=tuple(round(a+(b-a)*t) for a,b in zip(rgb(upper),rgb(lower))))
    draw = ImageDraw.Draw(bg)
    ink = '#fff9f5' if dark else '#24354a'
    accent = ('#ff9d78' if warm else '#ff90c1') if dark else '#95e4b8'
    if dark:
        draw.rounded_rectangle((39,39,1041,h-39),radius=56,fill='#171519')
    fonts = Path(os.environ['WINDIR']) / 'Fonts'
    def face(size, bold=True):
        return ImageFont.truetype(str(fonts / ('msyhbd.ttc' if bold else 'msyh.ttc')),size)
    art = None
    if spec.get('input'):
        with Image.open(spec['input']) as source:
            art = ImageOps.exif_transpose(source).convert('RGBA')
    left, right = 105, 971
    if dark and art is not None:
        avatar = ImageOps.fit(art,(68,68),centering=(.5,.34))
        mask=Image.new('L',(68,68))
        ImageDraw.Draw(mask).ellipse((0,0,67,67),fill=255)
        bg.paste(avatar,(left,99),mask)
    header_x = left + (85 if dark and art is not None else 0)
    draw.text((header_x,135),'小鱼',fill=ink,font=face(32),anchor='lm')
    if spec['total']>1:
        draw.text((right,135),f"{spec['index']:02} / {spec['total']:02}",font=face(27,False),fill=ink,anchor='rm')
    if not dark and art is not None:
        side=226
        corner=ImageOps.contain(art,(side,side),Image.Resampling.LANCZOS)
        x, y = right-corner.width, h-89-corner.height
        bg.paste(corner,(x,y),corner)
    text=spec['text'].strip()
    marked=set()
    terms=spec.get('highlights') or []
    if not terms:
        clauses=re.findall(r'[\w\u3400-\u9fff]{2,}',text)
        if clauses:
            terms=[clauses[-1][-5:]]
    for term in terms:
        for match in re.finditer(re.escape(term),text):
            marked.update(range(*match.span()))
    top=229
    bottom=h-(358 if not dark and art is not None else 150)
    closing=set('，。！？、；：）》】”’…')
    def wrap(paragraph, offset, widths):
        @lru_cache(None)
        def best(i):
            if i == len(paragraph):
                return 0, []
            best_score, best_rows = float('inf'), []
            line_width = 0
            for j in range(i+1,len(paragraph)+1):
                line_width += widths[paragraph[j-1]]
                if line_width > right-left:
                    break
                tail, rows = best(j)
                spare = 1-line_width/(right-left)
                cost = spare**2 * (0.6 if j == len(paragraph) else 1)
                if j < len(paragraph):
                    if paragraph[j] in closing or paragraph[j-1] in '（《【“‘':
                        cost += 8
                    if j+offset in marked and j+offset-1 in marked:
                        cost += 1.8
                    if paragraph[j-1] in closing:
                        cost -= .28
                if j-i==1 and i>0:
                    cost += 1
                if tail+cost < best_score:
                    best_score = tail+cost
                    best_rows = [range(offset+i,offset+j),*rows]
            return best_score, best_rows
        return best(0)[1] if paragraph else [[]]
    for size in range(119,39,-3):
        f=face(size)
        widths={c:draw.textlength(c,font=f) for c in set(text)}
        rows=[]
        offset=0
        for paragraph in text.split('\n'):
            rows.extend(wrap(paragraph,offset,widths))
            offset+=len(paragraph)+1
        step=round(size*1.31)
        if len(rows)*step<=bottom-top:
            break
    else:
        raise ValueError('字卡放不下，请拆页')
    y=top+(bottom-top-len(rows)*step)//2
    for row in rows:
        x=left
        for i in row:
            c=text[i]
            width=widths[c]
            if i in marked and not dark:
                draw.rectangle((int(x)-1,y+int(size*.65),int(x+width)+1,y+size), fill=accent)
            draw.text((x,y+size),c,font=f,anchor='ls',fill=accent if dark and i in marked else ink)
            x+=width
        y+=step
    bg.save(spec['output'],quality=95,subsampling=0,optimize=True)

def render(spec):
    if spec.get('note'):
        text_card(spec)
        return
    canvas_height = 1920 if spec['video'] else 1440
    with Image.open(spec['input']) as src:
        art = ImageOps.exif_transpose(src).convert('RGBA')
    dark = spec['theme'] == 'night'
    paper = '#17243a' if dark else '#f8f4e9'
    ink = '#fff5e9' if dark else '#132e42'
    accent = '#9bddd4' if dark else '#277673'
    rule = '#4e6474' if dark else '#c6d1c7'
    canvas = Image.new('RGB', (1080, canvas_height), paper)
    draw = ImageDraw.Draw(canvas)
    fonts = Path(os.environ['WINDIR']) / 'Fonts'
    def font(size, bold=False):
        return ImageFont.truetype(str(fonts / ('msyhbd.ttc' if bold else 'msyh.ttc')), size)
    draw.text((64, 38), '小鱼', font=font(34, True), fill=ink)
    if spec['total'] > 1:
        draw.text((1016, 47), f"{spec['index']:02}  /  {spec['total']:02}",
                  font=font(26), fill=accent, anchor='rt')
    draw.line((64, 100, 1016, 100), fill=rule, width=2)
    headline = spec['text'].strip()
    limit = 310 if spec['video'] else 270
    for size in range(84, 35, -3):
        face = font(size, True)
        rows = lines(draw, headline, face, 944)
        if len(rows)*(size+13) <= limit:
            break
    else:
        raise ValueError('画面文案太长，请拆成两页')
    text_h = len(rows)*(size+13) if headline else 0
    bottom = canvas_height-(135 if spec['video'] else 82)
    picture_bottom = bottom-text_h-48 if headline else bottom
    box = (952, picture_bottom-136)
    under = ImageOps.fit(art.convert('RGB'), box).filter(ImageFilter.GaussianBlur(34))
    bg = Image.blend(under, Image.new('RGB', box, paper), .49)
    scaled = ImageOps.contain(art, box, method=Image.Resampling.LANCZOS)
    bg.paste(scaled, ((box[0]-scaled.width)//2,(box[1]-scaled.height)//2), scaled)
    mask=Image.new('L',box)
    ImageDraw.Draw(mask).rounded_rectangle((0,0,box[0]-1,box[1]-1),radius=22,fill=255)
    canvas.paste(bg,(64,136),mask)
    if headline:
        y=picture_bottom+38
        draw.rounded_rectangle((66,y,146,y+8),4,fill=accent)
        for row in rows:
            y+=size+13
            draw.text((64,y),row,font=face,fill=ink,anchor='ls')
    canvas.save(spec['output'],quality=94,subsampling=0,optimize=True)

with open(sys.argv[1], encoding='utf-8') as manifest:
    for spec in json.load(manifest):
        render(spec)
