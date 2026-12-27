# Staging on AWS

**Nothing here has been created.** The files in `infra/aws` have been checked without an AWS account; see [what was checked](#what-was-checked). The first real run will show whether AWS accepts everything.

Staging is a private copy of the pilot, for made-up data only. While it exists it costs about as much as the pilot, by our estimate $45 a month, and that is on top of the pilot. Remove it when you do not need it.

## What the files describe

| Folder | What it makes | On another provider |
| --- | --- | --- |
| `account` | Once per AWS account: the store for the app's image, the record of who did what, emails about threats and spending | Set up again |
| `environment` | One environment, joined from the modules below | Written again |
| `modules/server` | One small server that runs the app's image | Any Linux server with Docker |
| `modules/database` | Managed PostgreSQL 16, one copy, with backups | Any PostgreSQL 16 |
| `modules/files` | A private, encrypted bucket. Used for project files, for tracking records (deleted after 30 days) and for the activity record | Any storage that speaks S3's language |
| `modules/worker` | A container that starts for one job and is then gone (Fargate) | The same image; the code that starts it changes |
| `modules/network` | The private network that joins them | Set up again |

Who can reach what:

- **Nobody can connect to the server from the internet**, because the app has no sign-in yet. You reach it through Amazon's own tunnel, after signing in to AWS. Opening it to customers over HTTPS is a later change that must wait for sign-in.
- Only the server can reach the database, and only over an encrypted connection.
- The app's container has the server's rights: the project files, the app's secrets and starting workers. FFmpeg and LibreOffice run in it too, so open only files you trust there until workers do that job.
- A worker has no rights in AWS and no keys. It can still make HTTPS connections to the internet, because Fargate fetches the image that way; closing that takes paid private connections. Decide on this before strangers can upload.
- No secret is in these files or in Terraform's state. The server reads each from Secrets Manager when the app starts.

What is not built yet: the app's own use of the database and the bucket, the program a worker runs, the malware scan of uploads, and deploying from GitHub. The server already has the rights to use the bucket and start workers.

## Set it up

Each step that says **costs money** or **creates** needs the owner's decision first.

You need [Terraform](https://developer.hashicorp.com/terraform/install) 1.10 or later (or OpenTofu), the [AWS command line](https://docs.aws.amazon.com/cli/latest/userguide/getting-started-install.html), its [Session Manager plug-in](https://docs.aws.amazon.com/systems-manager/latest/userguide/session-manager-working-with-install-plugin.html) and Docker.

1. **By hand, in the browser.** Make a new AWS account for Briefrender, apart from any that runs another website. Turn on two-step sign-in for its root user, then set up [IAM Identity Center](https://docs.aws.amazon.com/singlesignon/latest/userguide/getting-started.html): make a user for yourself, a permission set `AdministratorAccess`, and assign both to the account. Then connect the AWS command line. The first command asks for the address of your sign-in page, and the last one must show the new account's number:

   ```
   aws configure sso --profile briefrender
   export AWS_PROFILE=briefrender
   aws sts get-caller-identity
   ```

   Every new terminal needs the `export` line. When the sign-in has run out, run `aws sso login`.

2. **Make the bucket for Terraform's state.** It creates one bucket. In the commands, replace `111122223333` with the account's number.

   ```
   aws s3api create-bucket --bucket briefrender-terraform-111122223333 --region us-west-2 \
     --create-bucket-configuration LocationConstraint=us-west-2
   aws s3api put-bucket-versioning --bucket briefrender-terraform-111122223333 \
     --versioning-configuration Status=Enabled
   ```

3. **Write down your settings** in three files. Git ignores them, because this repository is public.

   `infra/aws/state.config`:

   ```
   bucket = "briefrender-terraform-111122223333"
   region = "us-west-2"
   ```

   `infra/aws/account/terraform.tfvars`:

   ```
   account_id  = "111122223333"
   alert_email = "you@example.com"
   ```

   `infra/aws/environment/terraform.tfvars`:

   ```
   account_id    = "111122223333"
   app_image_tag = "first"
   ```

4. **Prepare the account** (creates things, costs a few dollars a month). `apply` lists everything and waits for `yes`. Open the link in the email that AWS sends you, or no threat alert will arrive.

   ```
   cd infra/aws/account
   terraform init -backend-config=../state.config
   terraform apply
   ```

   Then check that an alert really arrives. This makes a pretend finding, and an email should follow within some minutes:

   ```
   aws guardduty create-sample-findings --region us-west-2 --finding-types Backdoor:EC2/DenialOfService.Tcp \
     --detector-id "$(aws guardduty list-detectors --region us-west-2 --query 'DetectorIds[0]' --output text)"
   ```

5. **Send the image**, from the repository's root. It must be built for ARM, which a Mac with an Apple processor does by itself. Use a new tag each time, because a tag can never be changed.

   ```
   repository=$(terraform -chdir=infra/aws/account output -raw app_image_repository)
   docker build --platform linux/arm64 -f infra/app-image/Dockerfile -t "$repository:first" .
   aws ecr get-login-password --region us-west-2 | docker login --username AWS --password-stdin "${repository%%/*}"
   docker push "$repository:first"
   ```

6. **Make the environment** (creates the server and database, costs money from then on). It takes about 15 minutes.

   ```
   cd infra/aws/environment
   terraform init -backend-config=../state.config -backend-config="key=staging.tfstate"
   terraform apply
   ```

7. **Open the app.** Run the command that this prints, leave it running, and open <http://127.0.0.1:4181/> on your computer. The port must stay 4181. Stop your local app first if it uses that port.

   ```
   terraform output -raw open_the_app
   ```

The server starts the `app` command, so the image must be built from a version that has it.

8. **Make a first video.** The page's own advice is for a computer with the repository on it. On the server, connect with `aws ssm start-session --region us-west-2 --target <server id>` and run:

   ```
   sudo docker exec briefrender-app node apps/cli/src/main.ts brief apps/media-executor/src/brief-deck/samples/week-of-pull-requests.brief.json --out /videos/first
   sudo docker exec briefrender-app node apps/cli/src/main.ts plan /videos/first --stand-in --no-tracking
   ```

## Later

**A new version of the app.** Push an image with a new tag, put the tag in `terraform.tfvars`, run `terraform apply`, then restart the app:

```
aws ssm send-command --region us-west-2 --instance-ids "$(terraform output -raw server_id)" \
  --document-name AWS-RunShellScript --parameters commands='systemctl restart briefrender'
```

**A secret setting.** Put its name in `terraform.tfvars`, for example `app_secret_names = ["BRIEFRENDER_DATABASE_URL"]`, and apply. This replaces the server. Then type the value into Secrets Manager in the browser, so that it is in no file and not in your terminal's history. The app starts once every secret has a value. For the database, end the address with `?sslmode=verify-full` and use a user made for the app, never the administrator. That user needs rights on the tables that the migrations make, which the migrations do not give; the steps for this are written once the app saves to the database.

**When it does not start.** Connect with `aws ssm start-session --region us-west-2 --target <server id>`. `journalctl -u briefrender` shows the start, and `/var/log/cloud-init-output.log` the first setup. The app's own messages are in CloudWatch under `/briefrender/briefrender-staging/app`.

**Growing.** `server_type`, `database_type` and `database_has_standby` in `environment/variables.tf` change the sizes. Changing a size stops the app for a few minutes. In production, the database changes only in its weekly maintenance window. A second server and a load balancer are a later step.

**Until the app saves to the database, its videos are only on the server's disk.** They are gone when the server is replaced, which happens when its setup or the list of secrets changes. Terraform says `must be replaced` before it does that.

**A production environment** needs a state of its own. In a folder that was used for staging, run this before you set `environment = "production"`, and never add `-migrate-state`. Without it, Terraform replaces staging and deletes its database:

```
terraform init -reconfigure -backend-config=../state.config -backend-config="key=production.tfstate"
```

**Removing staging.** Empty the two buckets first, old versions included; AWS refuses to delete one that holds files. Then, in `infra/aws/environment`, run `terraform destroy`. Its database is deleted without a last copy. An environment named `production` refuses that.

## What was checked

GitHub runs these for every change to the files, and none needs an AWS account:

```
terraform fmt -check -recursive infra/aws
terraform -chdir=infra/aws/environment init -backend=false
terraform -chdir=infra/aws/environment validate
terraform -chdir=infra/aws/environment test
shellcheck infra/app-image/*.sh infra/aws/modules/server/*.sh
```

They show that the files are well formed and that the safety settings are there, such as a database without a public address and a worker without rights. The server's start script was also run once on Linux with a pretend `aws` program and the real image. Not checked: whether AWS accepts the permissions, the first setup of a real server, `/tmp` in a Fargate worker, and the real price.
