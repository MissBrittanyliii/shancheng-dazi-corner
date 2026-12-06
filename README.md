# 山城·搭子角

面向重庆大学生的结伴平台，用于约饭、约展、约出行。界面为 baby 蓝 / baby 粉的「云朵面包」手绘风，会按北京时间自动切换白天和夜晚主题。

纯 HTML + CSS + JavaScript 实现，无任何框架、无需 npm，直接用浏览器打开 `index.html` 即可运行。

## 在线预览

https://shancheng-dazi-corner.app.workbuddy.host/?sharecode=43ORANGH6V

## 文件说明

| 文件 | 作用 |
| --- | --- |
| `index.html` | 页面结构：顶部栏、邀约列表、发布表单、详情/私信/资料弹窗 |
| `style.css` | 全部样式：配色、手绘风卡片、昼夜主题、背景动画、手机端适配 |
| `app.js` | 全部逻辑：邀约的增删改查、搜索筛选排序、详情、留言、私信、图片压缩与本地存储 |
| `FIELD_AGREEMENT.md` | 给后端对接用的字段约定：字段名、类型、必填项、枚举、接口形态 |

## 怎么运行

1. 下载本仓库（Code → Download ZIP）并解压。
2. 双击 `index.html` 用浏览器打开。
3. 点右上角「发布邀约」填写表单并保存，新邀约会加到列表最上面。

## 数据存在哪

当前是纯前端演示版：邀约、留言、私信、个人资料都保存在**各自浏览器的 localStorage / sessionStorage** 里，不会在不同人之间共享。刷新页面、更新代码都不会丢，但换浏览器或换设备看不到。

要接后端时，把 `app.js` 里的 `loadInvitations()` 换成真实的 `fetch` 即可，字段约定见 `FIELD_AGREEMENT.md`。
