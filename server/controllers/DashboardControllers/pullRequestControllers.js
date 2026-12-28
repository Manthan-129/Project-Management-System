const Team= require('../../models/Team');
const Task= require('../../models/Task');
const User= require('../../models/User');
const PullRequest= require('../../models/PullRequest');
const { enqueueEmail } = require('../../queues/emailQueue');
const { getSenderAddress } = require('../../configs/emailConfig');
const { enqueueNotification } = require('../../queues/notificationQueue');
const { pullRequestTemplate, pullRequestReviewTemplate } = require('../../utils/emailTemplates');
const { emitToTeam, emitToUser } = require('../../configs/socket');
const { runInTransaction } = require('../../utils/transactionHelper');

const createPullRequest= async (req, res) => {
    try{
        const userId= req.userId;
        const taskId = req.body.taskId || req.body.task || req.params.taskId;
        const {githubPRLink, message}= req.body;
        
        const trimmedLink= githubPRLink?.trim();
        const trimmedMessage= message?.trim();

        if(!trimmedLink) return res.status(400).json({success: false, message: 'GitHub PR link is required'});

        const task= await Task.findById(taskId).populate('assignedTo', '_id firstName lastName profilePicture username').populate('assignedBy', '_id firstName lastName profilePicture username');

        if(!task) return res.status(404).json({success: false, message: 'Task not found'});

        if(task.assignedTo._id.toString() !== userId.toString()){
            return res.status(403).json({success: false, message: "Only the assigned user can submit a pull request for this task"});
        }

        const existingPR= await PullRequest.findOne({task: taskId, sender: userId, status: 'pending'});

        if(existingPR) return res.status(400).json({success: false, message: 'You already have a pending pull request for this task'});

        const team= await Team.findById(task.team).populate('leader', 'firstName lastName username email').lean();
        if(!team){
            return res.status(404).json({success: false, message: "Team not found"});
        }

        const newPR= new PullRequest({
            task: taskId,
            team: task.team,
            sender: userId,
            githubPRLink: trimmedLink,
            message: trimmedMessage,
        });

        await runInTransaction(async (session) => {
            const opts = session ? { session } : {};
            await newPR.save(opts);
            task.status = 'in-review';
            await task.save(opts);
        });
        
        await newPR.populate([
            { path: 'sender', select: 'firstName lastName username profilePicture' },
            { path: 'task', select: 'title description status priority' },
        ]);

        const emailTemplate= pullRequestTemplate({
            taskTitle: task.title,
            senderName: task.assignedTo.firstName + ' ' + task.assignedTo.lastName,
            githubPRLink: trimmedLink,
            message: trimmedMessage || '',
        });

        if (team && team.leader && team.leader.email) {
            const mailOptions= {
                from: getSenderAddress("DevDash Support"),
                to: team.leader.email,
                subject: emailTemplate.subject,
                text: emailTemplate.html.replace(/<[^>]+>/g, ''),
                html: emailTemplate.html,
            };

            enqueueEmail(mailOptions);
        }

        enqueueNotification({
            recipient: team.leader._id || team.leader,
            actor: userId,
            type: 'pr-created',
            title: 'New Pull Request submitted',
            message: `${task.assignedTo.firstName} ${task.assignedTo.lastName} submitted a PR for "${task.title}".`,
            metadata: {
                taskId: task._id,
                teamId: task.team,
                pullRequestId: newPR._id,
                prLink: trimmedLink,
            },
        });

        const teamIdStr = task.team.toString();
        emitToTeam(teamIdStr, "pr:created", { pullRequest: newPR, teamId: teamIdStr });
        emitToTeam(teamIdStr, "task:status_updated", {
            taskId: task._id,
            status: "in-review",
            task,
            teamId: teamIdStr,
        });

        res.status(201).json({success: true, message: 'Pull request submitted successfully', pullRequest: newPR});

    } catch (error) {
        console.error('Error creating pull request:', error);
        res.status(500).json({success: false, message: 'Server error while creating pull request'});
    }
}

const reviewPullRequest= async (req, res) => {
    try{
        const userId= req.userId;
        const {pullRequestId}= req.params;
        const {status, reviewNote}= req.body;

        if(!['accepted', 'rejected'].includes(status)){
            return res.status(400).json({success: false, message: "Status must be either 'accepted' or 'rejected'"});
        }

        const pullRequest= await PullRequest.findById(pullRequestId).populate('sender', 'firstName lastName username email').populate('task', 'title team');

        if(!pullRequest) return res.status(404).json({success: false, message: 'Pull request not found'});

        const team= await Team.findById(pullRequest.task.team).populate('leader', '_id firstName lastName username email').lean();

        if(!team) return res.status(404).json({success: false, message: 'Team not found'});

        const userIdStr = userId.toString();
        const isLeaderOrAdmin= team.leader._id.toString() === userIdStr || team.members.some(m => m.user.toString() === userIdStr && m.role === 'admin');

        if(!isLeaderOrAdmin){
            return res.status(403).json({success: false, message: "Only the team leader or admins can review pull requests"});
        }

        if(pullRequest.status !== 'pending'){
            return res.status(400).json({success: false, message: 'Only pending pull requests can be reviewed'});
        }

        const task= await Task.findById(pullRequest.task._id);

        await runInTransaction(async (session) => {
            const opts = session ? { session } : {};
            pullRequest.status = status;
            pullRequest.reviewNote = reviewNote?.trim() || '';
            pullRequest.reviewedBy = userId;
            pullRequest.reviewedAt = new Date();
            await pullRequest.save(opts);

            if(task){
                if(status === 'accepted'){
                    task.status= 'completed';
                    task.completedAt= new Date();
                } else if(status === 'rejected'){
                    task.status= 'in-progress';
                }
                await task.save(opts);
            }
        });

        if(task){
            await task.populate([
                { path: 'assignedTo', select: 'username firstName lastName profilePicture email' },
                { path: 'assignedBy', select: 'username firstName lastName profilePicture email' }
            ]);
        }

        const senderEmail = pullRequest.sender.email;
        await pullRequest.populate([
            { path: 'sender', select: 'firstName lastName username profilePicture' },
            { path: 'reviewedBy', select: 'firstName lastName username profilePicture' },
            { path: 'task', select: 'title description status priority' },
        ]);
        const reviewerInfo = await User.findById(userId).select('firstName lastName').lean();
        const emailTemplate = pullRequestReviewTemplate({
            taskTitle: pullRequest.task.title,
            reviewerName: `${reviewerInfo?.firstName || 'Team'} ${reviewerInfo?.lastName || ''}`.trim(),
            status,
            reviewNote: reviewNote?.trim() || '',
        });
        if (senderEmail) {
            const mailOptions= {
                from: getSenderAddress("DevDash Support"),
                to: senderEmail,
                subject: emailTemplate.subject,
                text: emailTemplate.html.replace(/<[^>]+>/g, ''),
                html: emailTemplate.html,
            };
            
            enqueueEmail(mailOptions);
        }

        enqueueNotification({
            recipient: pullRequest.sender._id || pullRequest.sender,
            actor: userId,
            type: 'pr-reviewed',
            title: `Pull Request ${status}`,
            message: `Your PR for "${pullRequest.task.title}" was ${status}${reviewNote ? `: "${reviewNote}"` : '.'}`,
            metadata: {
                taskId: pullRequest.task._id,
                teamId: team._id,
                pullRequestId: pullRequest._id,
                status,
            },
        });

        const teamIdStr = (team._id || team).toString();
        emitToTeam(teamIdStr, "pr:reviewed", { pullRequest, teamId: teamIdStr });
        emitToUser(pullRequest.sender._id, "pr:reviewed", { pullRequest, teamId: teamIdStr });

        if (task) {
            emitToTeam(teamIdStr, "task:status_updated", {
                taskId: task._id,
                status: task.status,
                completedAt: task.completedAt,
                task,
                teamId: teamIdStr,
            });
        }

        return res.status(200).json({success: true, message: 'Pull request reviewed successfully', pullRequest});

    }catch(error){
        console.log('Error reviewing pull request:', error.message);
        return res.status(500).json({success: false, message: 'Server error while reviewing pull request'});
    }
}

const getTeamPullRequests= async (req, res) => {
    try{
        const userId= req.userId;
        const {teamId}= req.params;
        const {status}= req.query;

        if(status && !['pending', 'accepted', 'rejected'].includes(status)){
            return res.status(400).json({success: false, message: "Status filter must be either 'pending', 'accepted', or 'rejected'"});
        }

        const team= await Team.findById(teamId).select('leader members').lean();

        if(!team) return res.status(404).json({success: false, message: 'Team not found'});

        const userIdStr = userId.toString();
        const isMember= team.members.some(m => m.user.toString() === userIdStr) || team.leader.toString() === userIdStr;

        if(!isMember){
            return res.status(403).json({success: false, message: "Only team members can view pull requests"});
        }

        const pullRequests= await PullRequest.find({team: teamId, status: status || 'pending'}).select('reviewedBy task status githubPRLink message sender createdAt')
        .populate('reviewedBy', 'firstName lastName username profilePicture')
        .populate('task', 'title description status priority dueDate')
        .populate('sender', 'firstName lastName username profilePicture')
        .sort({createdAt: -1})
        .lean();

        return res.status(200).json({success: true, pullRequests});

    }catch(error){
        console.error("Error fetching team pull requests:", error);
        return res.status(500).json({success: false, message: "Server error while fetching team pull requests"});
    }

}

const getMyPullRequests= async (req, res) => {
    try{
        const userId= req.userId;
        const {status}= req.query;
        
        if(status && !['pending', 'accepted', 'rejected', 'all-status'].includes(status)){
            return res.status(400).json({success: false, message: "Status filter must be either 'pending', 'accepted', or 'rejected'"});
        }

        const query = { sender: userId };
        if (status && status !== 'all-status') {
            query.status = status;
        }
        const [pullRequests, allUserPRs] = await Promise.all([
            PullRequest.find(query)
                .populate([
                    { path: 'task', select: 'title description status priority dueDate' },
                    { path: 'sender', select: 'firstName lastName username profilePicture' },
                    { path: 'reviewedBy', select: 'firstName lastName username profilePicture' },
                ])
                .sort({ createdAt: -1 })
                .lean(),
            PullRequest.find({ sender: userId }).select('status').lean(),
        ]);
        const stats = { total: allUserPRs.length, pending: 0, accepted: 0, rejected: 0 };
        for (const pr of allUserPRs) {
            if (stats[pr.status] !== undefined) stats[pr.status]++;
        }

        const filteredPRs = status && status !== 'all-status' ? pullRequests.filter(pr => pr.status === status) : pullRequests;

        return res.status(200).json({ success: true, pullRequests: filteredPRs, stats });

    }catch(error){
        console.error("Error fetching my pull requests:", error);
        return res.status(500).json({success: false, message: "Server error while fetching my pull requests"});
    }
}

module.exports= {createPullRequest, reviewPullRequest, getTeamPullRequests, getMyPullRequests};