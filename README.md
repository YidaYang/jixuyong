# 济续用

济续用是 Tibo 小组开发的校园旧物公益回收与共享平台。师生可以预约上门回收或到固定点投放旧物，查看物品去向，并用积分预约领取可再次使用的物品。

以教材为例，学生提交两本闲置教材后，回收员与学生核对实物，完成交接和分类。学校将教材按去向合并成批次，合作机构接收后登记处理结果。经学校审核，适合继续使用的教材可以重新上架，供其他同学预约领取。

## 本地运行

项目使用原生 JavaScript、Express 5 和 MySQL。请安装 Node.js 24 或更高版本、MySQL Server 8.4 或更高版本，并为上传目录所在磁盘预留至少 10 GB 可用空间。

在 Windows 上，将 MySQL 的 `bin` 目录加入 `PATH`。在第一个终端中执行以下命令。

```powershell
git clone https://github.com/YidaYang/jixuyong.git
cd jixuyong
npm ci
npm run db:local
```

本地数据库启动后，保留第一个终端，在项目目录打开第二个终端。

```powershell
npm start
```

打开 [本地首页](http://127.0.0.1:3000/)，选择演示身份。示例账号共用密码 `JxyDemo2026!`，仅供本机演示。首次体验可按[教材回收和领取流程](docs/完整体验流程.md)切换账号。

| 账号 | 角色 | 主要操作 |
| --- | --- | --- |
| `student`、`student2` | 学生或教职工 | 提交旧物、预约回收、查看积分、预约领取 |
| `collector` | 回收员 | 接单、登记交接、分类计分 |
| `school` | 学校管理人员 | 派单、管理批次、审核结果、核销领取码 |
| `partner` | 合作机构 | 认领批次、登记处理结果、申请上架 |
| `admin` | 系统管理员 | 管理账号、权限和审计记录 |

## 配置与部署

应用启动时读取项目根目录的 `.env`。可参考 [.env.example](.env.example) 配置数据库、注册邮箱域名、邮件服务和地图服务。默认情况下，学校管理人员负责核验新账号。配置发信服务后，用户可以通过邮箱验证码完成注册。

地图默认使用 OpenStreetMap。地址搜索会把查询内容或坐标发送给 Nominatim。将 `GEOCODER_URL` 设为 `none` 可关闭地址搜索，将 `MAP_TILE_URL` 设为 `none` 可关闭底图。

公开部署时请使用独立的空数据库，设置 `DEMO_MODE=0`、独立的管理员和数据库密码，并启用 HTTPS。请勿将本地演示数据、密钥或上传文件提交到仓库。

- [Docker Compose 与 HTTPS 部署](docs/部署详情.md)
- [本机运行、数据库迁移与备份恢复](docs/演示与部署.md)
- [系统设计](docs/系统设计.md)、[数据表关系图](database/核心数据表ER图.png)和 [API 文档](docs/API.md)

## 运行测试

在本机数据库运行时执行以下命令。若使用自建 MySQL，请将 `TEST_DATABASE_URL` 指向独立测试实例，测试账号需要具备创建和删除 `jixuyong_test_*` 测试库的权限。

```sh
npm run check
npm test
```

测试覆盖回收交接、积分与库存、预约和核销、角色权限、邮件注册、地图定位以及时间显示等功能。

## 开源许可

项目原创代码采用 [MIT 许可证](LICENSE)。页面照片的作者与来源见[图片清单](public/images/CREDITS.md)，照片按 [Unsplash License](https://unsplash.com/license) 使用。DM Sans 字体采用 [SIL Open Font License 1.1](public/fonts/DM-Sans-OFL.txt)。
